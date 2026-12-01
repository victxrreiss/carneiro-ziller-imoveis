// Leads → GranCRM: corpo do lead, tentativas, trava e reenvio. O CRM é um `fetch` falso.
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { imoveis, interesses } from "@/lib/dados/esquema";
import { criarAmbiente, type Ambiente } from "@/lib/dados/testes";
import { ESPERAS_MIN, limparCacheUsuarios, montarLead, reenviarLeadCRM, sincronizarLeadsCRM, usuarioDoCRM, type DadosLead } from "./crm";
import { registrarInteresse } from "./servidor";

let amb: Ambiente;
beforeAll(async () => {
  amb = await criarAmbiente();
});
beforeEach(async () => {
  await amb.reiniciar({ imoveis: true });
  limparCacheUsuarios();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const ENV = { GRANCRM_API_KEY: "gck_teste", GRANCRM_URL: "https://crm.test/", SITE_URL: "https://site.test" };
const MIN = 60_000;

type Chamada = { url: string; metodo: string; cabecalhos: Record<string, string>; corpo: unknown };

/** CRM falso: `leads` decide a resposta de cada POST; `/users` devolve a equipe. */
function crmFalso(leads: (n: number) => Response | Promise<Response>, equipe = [{ id: "u-mariana", name: "Mariana Costa", role: "seller", active: true }]) {
  const chamadas: Chamada[] = [];
  let n = 0;
  const buscar = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    chamadas.push({ url: u, metodo: init?.method ?? "GET", cabecalhos: (init?.headers ?? {}) as Record<string, string>, corpo: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (u.endsWith("/users")) return Response.json({ status: "success", data: { users: equipe } });
    return leads(++n);
  }) as unknown as typeof fetch;
  return { buscar, chamadas, posts: () => chamadas.filter((c) => c.metodo === "POST") };
}
const criado = (id = "lead-1", number = 716) => Response.json({ status: "success", data: { lead: { id, number } } }, { status: 201 });

async function novoLead(imovel = true, agora = Date.now()) {
  if (imovel) await amb.db.update(imoveis).set({ responsavelId: amb.mariana.id, situacao: "publicado" }).where(eq(imoveis.id, "cz1009"));
  const r = await registrarInteresse(
    {
      ...(imovel ? { imovelId: "cz1009", codigo: "CZ1009" } : { origem: "contato" }),
      nome: "Carla Souza",
      telefone: "+5531999998888",
      email: "carla@exemplo.test",
      observacoes: "Posso visitar sábado?",
      origem: imovel ? "site" : "contato",
      url: imovel ? "/imovel/cz1009" : "/contato",
    },
    `10.0.0.${Math.floor(Math.random() * 250)}`,
    agora,
    amb.db,
  );
  if (!r.ok) throw new Error("lead não gravado");
  return r.id;
}
const linha = async (id: string) => (await amb.db.select().from(interesses).where(eq(interesses.id, id)))[0];

describe("sincronizarLeadsCRM", () => {
  test("sem GRANCRM_API_KEY não faz nada e o lead fica pendente", async () => {
    const id = await novoLead();
    const crm = crmFalso(() => criado());
    expect(await sincronizarLeadsCRM({ db: amb.db, buscar: crm.buscar, env: { SITE_URL: "https://site.test" } })).toBeNull();
    expect(crm.chamadas).toHaveLength(0);
    expect((await linha(id)).crmSituacao).toBe("pendente");
  });

  test("envia o lead com chave, idempotência e corretor; guarda id e número do negócio", async () => {
    const id = await novoLead();
    const crm = crmFalso(() => criado("lead-abc", 716));
    expect(await sincronizarLeadsCRM({ db: amb.db, buscar: crm.buscar, env: ENV })).toEqual({ enviados: 1, pendentes: 0, erros: 0 });

    const [post] = crm.posts();
    expect(post.url).toBe("https://crm.test/api/external/v1/leads");
    expect(post.cabecalhos).toMatchObject({ Authorization: "Bearer gck_teste", "Idempotency-Key": id });
    expect(post.corpo).toMatchObject({
      contactName: "Carla Souza",
      contactPhone: "5531999998888",
      contactEmail: "carla@exemplo.test",
      tags: ["Site", "Interesse em imóvel"],
      assignedTo: "u-mariana",
    });
    const corpo = post.corpo as { title: string; description: string };
    expect(corpo.title).toMatch(/^Carla Souza · CZ1009$/i);
    expect(corpo.description).toContain("https://site.test/imovel/cz1009");
    expect(corpo.description).toContain("Posso visitar sábado?");
    expect(await linha(id)).toMatchObject({ crmSituacao: "enviado", crmLeadId: "lead-abc", crmLeadNumero: 716, crmTentativas: 1, crmErro: null });

    // Já enviado: a próxima rodada não manda de novo.
    await sincronizarLeadsCRM({ db: amb.db, buscar: crm.buscar, env: ENV });
    expect(crm.posts()).toHaveLength(1);
  });

  test("contato geral: sem imóvel nem dono, com a tag da página de contato", async () => {
    await novoLead(false);
    const crm = crmFalso(() => criado());
    await sincronizarLeadsCRM({ db: amb.db, buscar: crm.buscar, env: ENV });
    expect(crm.chamadas.some((c) => c.url.endsWith("/users"))).toBe(false);
    const corpo = crm.posts()[0].corpo as Record<string, unknown>;
    expect(corpo).toMatchObject({ title: "Carla Souza · Contato pelo site", tags: ["Site", "Página de contato"] });
    expect(corpo).not.toHaveProperty("assignedTo");
  });

  test("CRM fora do ar: fica pendente e espera antes de tentar de novo; depois vai", async () => {
    const agora = Date.now();
    const id = await novoLead(true, agora);
    const fora = crmFalso(() => new Response("", { status: 503 }));
    expect(await sincronizarLeadsCRM({ db: amb.db, buscar: fora.buscar, env: ENV, agora })).toEqual({ enviados: 0, pendentes: 1, erros: 0 });
    expect(await linha(id)).toMatchObject({ crmSituacao: "pendente", crmTentativas: 1, crmErro: "HTTP 503" });

    // Antes da espera, nada é tentado.
    await sincronizarLeadsCRM({ db: amb.db, buscar: fora.buscar, env: ENV, agora: agora + 30_000 });
    expect(fora.posts()).toHaveLength(1);

    const volta = crmFalso(() => criado());
    await sincronizarLeadsCRM({ db: amb.db, buscar: volta.buscar, env: ENV, agora: agora + ESPERAS_MIN[0] * MIN });
    expect(await linha(id)).toMatchObject({ crmSituacao: "enviado", crmTentativas: 2, crmErro: null });
  });

  test("dados recusados (422) viram erro na hora; o reenvio do painel volta para a fila", async () => {
    const id = await novoLead();
    const recusa = crmFalso(() => Response.json({ status: "fail", message: "contactEmail inválido" }, { status: 422 }));
    expect(await sincronizarLeadsCRM({ db: amb.db, buscar: recusa.buscar, env: ENV })).toEqual({ enviados: 0, pendentes: 0, erros: 1 });
    expect(await linha(id)).toMatchObject({ crmSituacao: "erro", crmErro: "HTTP 422: contactEmail inválido" });

    expect(await reenviarLeadCRM(id, amb.db)).toBe(true);
    expect(await linha(id)).toMatchObject({ crmSituacao: "pendente", crmTentativas: 0, crmErro: null });
    // Pendente ou enviado não "reenvia".
    expect(await reenviarLeadCRM(id, amb.db)).toBe(false);
  });

  test("acabaram as tentativas: vira erro", async () => {
    let agora = Date.now();
    const id = await novoLead(true, agora);
    const fora = crmFalso(() => new Response("", { status: 500 }));
    for (let i = 0; i <= ESPERAS_MIN.length; i++) {
      await sincronizarLeadsCRM({ db: amb.db, buscar: fora.buscar, env: ENV, agora });
      agora += 2 * 1440 * MIN;
    }
    expect(fora.posts()).toHaveLength(ESPERAS_MIN.length + 1);
    expect((await linha(id)).crmSituacao).toBe("erro");
  });

  test("lead de antes da integração não vai sozinho", async () => {
    const id = await novoLead();
    await amb.db.update(interesses).set({ crmSituacao: "anterior" }).where(eq(interesses.id, id));
    const crm = crmFalso(() => criado());
    await sincronizarLeadsCRM({ db: amb.db, buscar: crm.buscar, env: ENV });
    expect(crm.posts()).toHaveLength(0);
  });

  test("duas rodadas ao mesmo tempo mandam o lead uma vez só", async () => {
    await novoLead();
    let libera: () => void = () => {};
    const segura = new Promise<void>((r) => (libera = r));
    const crm = crmFalso(async () => {
      await segura;
      return criado();
    });
    const a = sincronizarLeadsCRM({ db: amb.db, buscar: crm.buscar, env: ENV });
    const b = sincronizarLeadsCRM({ db: amb.db, buscar: crm.buscar, env: ENV });
    await new Promise((r) => setTimeout(r, 50));
    libera();
    await Promise.all([a, b]);
    expect(crm.posts()).toHaveLength(1);
  });
});

describe("montarLead e usuarioDoCRM", () => {
  const base: DadosLead = {
    id: "x",
    nome: "Ana",
    telefone: "+5531988887777",
    email: "ana@x.test",
    observacoes: "",
    origem: "site",
    codigo: "CZ1444",
    pagina: "",
    criadoEm: new Date("2026-12-01T15:00:00Z"),
    imovel: { id: "cz1444", titulo: "Apartamento no Vale do Sereno" },
    responsavel: null,
  };

  test("imóvel excluído depois: fica o código, sem link", () => {
    const l = montarLead({ ...base, imovel: null }, "https://site.test", []);
    expect(l.description).toContain("Interesse no imóvel CZ1444");
    expect(l.description).not.toContain("https://site.test/imovel");
    expect(l.tags).toEqual(["Site", "Interesse em imóvel"]);
    expect(l.description).toContain("01/12/2026, às 12h00");
  });

  test("dono pelo nome, sem acento nem caixa; homônimo ou inativo não vale", () => {
    const lista = [
      { id: "1", nome: "Mariana  Costa", ativo: true },
      { id: "2", nome: "João Silva", ativo: true },
      { id: "3", nome: "joao silva", ativo: true },
      { id: "4", nome: "Paulo Menezes", ativo: false },
    ];
    expect(usuarioDoCRM("MARIANA COSTA", lista)).toBe("1");
    expect(usuarioDoCRM("João Silva", lista)).toBeUndefined();
    expect(usuarioDoCRM("Paulo Menezes", lista)).toBeUndefined();
    expect(usuarioDoCRM("Ninguém", lista)).toBeUndefined();
  });
});
