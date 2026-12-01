// Imóveis → produtos do GranCRM: corpo, só o que mudou, desativação e limite por rodada. CRM falso.
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { crmProdutos, imoveis, imovelInterno } from "@/lib/dados/esquema";
import { criarAmbiente, type Ambiente } from "@/lib/dados/testes";
import { montarProduto, sincronizarImoveisCRM, type ImovelParaCRM } from "./produtos";

let amb: Ambiente;
beforeAll(async () => {
  amb = await criarAmbiente();
});
beforeEach(async () => {
  await amb.reiniciar({ imoveis: true });
  // Só dois publicados, para os testes contarem chamadas.
  await amb.db.update(imoveis).set({ situacao: "rascunho" });
  await amb.db.update(imoveis).set({ situacao: "publicado", responsavelId: amb.mariana.id }).where(eq(imoveis.id, "cz1009"));
  await amb.db.update(imoveis).set({ situacao: "publicado" }).where(eq(imoveis.id, "cz1010"));
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const ENV = { GRANCRM_API_KEY: "gck_teste", GRANCRM_URL: "https://crm.test", SITE_URL: "https://site.test" };
const urlFoto = (chave: string) => `https://site.test/cz-fotos/${chave}`;

type Chamada = { url: string; metodo: string; corpo: Record<string, unknown> };
function crmFalso(resposta: (c: Chamada) => Response = (c) => Response.json({ status: "success", data: { product: { id: `p-${c.corpo.externalCode ?? c.url.split("/").pop()}` } } }, { status: 201 })) {
  const chamadas: Chamada[] = [];
  const buscar = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const c = { url: String(url), metodo: init?.method ?? "GET", corpo: init?.body ? JSON.parse(String(init.body)) : {} };
    chamadas.push(c);
    return resposta(c);
  }) as unknown as typeof fetch;
  return { buscar, chamadas };
}
const rodar = (buscar: typeof fetch, extra: { agora?: number; limite?: number } = {}) =>
  sincronizarImoveisCRM({ db: amb.db, buscar, env: ENV, urlFoto, ...extra });
const linha = async (codigo: string) => (await amb.db.select().from(crmProdutos).where(eq(crmProdutos.codigo, codigo)))[0];

describe("sincronizarImoveisCRM", () => {
  test("sem GRANCRM_API_KEY não faz nada", async () => {
    const crm = crmFalso();
    expect(await sincronizarImoveisCRM({ db: amb.db, buscar: crm.buscar, env: { SITE_URL: "https://site.test" }, urlFoto })).toBeNull();
    expect(crm.chamadas).toHaveLength(0);
  });

  test("manda só os publicados, com código, link, foto e ativo; na rodada seguinte nada muda, nada vai", async () => {
    const crm = crmFalso();
    expect(await rodar(crm.buscar)).toEqual({ enviados: 2, desativados: 0, falhas: 0, restantes: 0 });
    expect(crm.chamadas.map((c) => [c.metodo, c.url, c.corpo.externalCode])).toEqual([
      ["POST", "https://crm.test/api/external/v1/products", "CZ1009"],
      ["POST", "https://crm.test/api/external/v1/products", "CZ1010"],
    ]);
    const p = crm.chamadas[0].corpo;
    expect(p).toMatchObject({ active: true, link: "https://site.test/imovel/cz1009" });
    expect(String(p.name)).toMatch(/^CZ1009 · /);
    expect(String(p.imageUrl)).toMatch(/^https:\/\/site\.test\/cz-fotos\//);
    expect(typeof p.defaultPrice).toBe("number");
    expect(String(p.description)).toContain("Corretor responsável: Mariana Costa");
    expect(await linha("CZ1009")).toMatchObject({ produtoId: "p-CZ1009", erro: null });

    await rodar(crm.buscar);
    expect(crm.chamadas).toHaveLength(2);
  });

  test("editou no painel: reenvia só aquele", async () => {
    const crm = crmFalso();
    await rodar(crm.buscar);
    await amb.db.update(imoveis).set({ titulo: "Título novo" }).where(eq(imoveis.id, "cz1010"));
    expect(await rodar(crm.buscar)).toMatchObject({ enviados: 1 });
    expect(crm.chamadas[2].corpo).toMatchObject({ externalCode: "CZ1010", name: "CZ1010 · Título novo" });
  });

  test("despublicado vai como inativo e sem link; excluído é desativado pelo id", async () => {
    const crm = crmFalso((c) =>
      c.metodo === "PATCH" ? Response.json({ status: "success", data: { product: { id: "p-CZ1010" } } }) : Response.json({ data: { product: { id: `p-${c.corpo.externalCode}` } } }, { status: 201 }),
    );
    await rodar(crm.buscar);
    await amb.db.update(imoveis).set({ situacao: "indisponivel" }).where(eq(imoveis.id, "cz1009"));
    await amb.db.delete(imoveis).where(eq(imoveis.id, "cz1010"));
    expect(await rodar(crm.buscar)).toMatchObject({ enviados: 1, desativados: 1 });
    expect(crm.chamadas[2].corpo).toMatchObject({ externalCode: "CZ1009", active: false, link: null });
    expect(crm.chamadas[3]).toMatchObject({ metodo: "PATCH", url: "https://crm.test/api/external/v1/products/p-CZ1010", corpo: { active: false } });
    expect((await linha("CZ1010")).hash).toBe("removido");

    // Desativado não volta a ser chamado.
    await rodar(crm.buscar);
    expect(crm.chamadas).toHaveLength(4);
  });

  test("foto recusada: manda de novo sem foto", async () => {
    const crm = crmFalso((c) =>
      c.corpo.imageUrl ? Response.json({ status: "fail", message: "imagem grande demais" }, { status: 400 }) : Response.json({ data: { product: { id: "p-x" } } }, { status: 201 }),
    );
    expect(await rodar(crm.buscar, { limite: 1 })).toMatchObject({ enviados: 1, falhas: 0, restantes: 1 });
    expect(crm.chamadas.map((c) => c.corpo.imageUrl === null)).toEqual([false, true]);
  });

  test("CRM fora do ar: guarda o erro e espera antes de tentar de novo", async () => {
    const agora = Date.now();
    const fora = crmFalso(() => new Response("", { status: 503 }));
    expect(await rodar(fora.buscar, { agora })).toMatchObject({ enviados: 0, falhas: 2 });
    expect(await linha("CZ1009")).toMatchObject({ produtoId: null, tentativas: 1, erro: "HTTP 503" });
    await rodar(fora.buscar, { agora: agora + 10_000 });
    expect(fora.chamadas).toHaveLength(2);
    const volta = crmFalso();
    expect(await rodar(volta.buscar, { agora: agora + 60_000 })).toMatchObject({ enviados: 2 });
    expect(await linha("CZ1009")).toMatchObject({ produtoId: "p-CZ1009", tentativas: 0, erro: null });
  });

  test("limite por rodada: o resto fica para a próxima", async () => {
    const crm = crmFalso();
    expect(await rodar(crm.buscar, { limite: 1 })).toMatchObject({ enviados: 1, restantes: 1 });
    expect(await rodar(crm.buscar, { limite: 1 })).toMatchObject({ enviados: 1, restantes: 0 });
    expect(crm.chamadas.map((c) => c.corpo.externalCode)).toEqual(["CZ1009", "CZ1010"]);
  });

  test("dados internos (proprietário, captação) nunca vão", async () => {
    await amb.db.insert(imovelInterno).values({ imovelId: "cz1009", proprietarioNome: "Proprietária Secreta", proprietarioTelefone: "(31) 90000-0000", alteradoPorId: amb.admin.id });
    const crm = crmFalso();
    await rodar(crm.buscar);
    expect(JSON.stringify(crm.chamadas)).not.toMatch(/Proprietária Secreta|90000-0000/);
  });
});

describe("montarProduto", () => {
  const base: ImovelParaCRM = {
    id: "cz1444",
    codigo: "CZ1444",
    situacao: "publicado",
    finalidade: "venda",
    tipo: "Casa em condomínio",
    titulo: "Casa no Vale dos Cristais",
    bairro: "Vale dos Cristais",
    cidade: "Nova Lima",
    valor: 3_500_000,
    valorLocacao: null,
    condominio: 1_800,
    iptu: 6_000,
    area: 420,
    areaTotal: 1_000,
    quartos: 4,
    suites: 4,
    banheiros: 6,
    vagas: 4,
    descricao: "x".repeat(5000),
    responsavel: "Andre",
    capa: null,
  };

  test("resumo, números e valores no começo; descrição cortada em 2000", () => {
    const p = montarProduto(base, "https://site.test", urlFoto);
    expect(p).toMatchObject({ name: "CZ1444 · Casa no Vale dos Cristais", category: "Casa em condomínio", defaultPrice: 3_500_000, imageUrl: null, active: true });
    expect(p.description.length).toBeLessThanOrEqual(2000);
    expect(p.description.split("\n").slice(0, 4)).toEqual([
      "Casa em condomínio · Venda · Vale dos Cristais, Nova Lima",
      "4 quartos (4 suítes) · 6 banheiros · 4 vagas · 420 m² construídos · terreno 1.000 m²",
      "Venda: R$ 3.500.000 · Condomínio: R$ 1.800/mês · IPTU: R$ 6.000/ano",
      "Corretor responsável: Andre",
    ]);
    expect(p.description.endsWith("…")).toBe(true);
  });

  test("locação usa o aluguel como preço; sem preço vai 0; nome longo é cortado em 120", () => {
    expect(montarProduto({ ...base, finalidade: "locacao", valor: null, valorLocacao: 12_000 }, "s", urlFoto).defaultPrice).toBe(12_000);
    expect(montarProduto({ ...base, valor: null }, "s", urlFoto).defaultPrice).toBe(0);
    expect(montarProduto({ ...base, titulo: "t".repeat(300) }, "s", urlFoto).name).toHaveLength(120);
  });
});
