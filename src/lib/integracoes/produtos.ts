// Imóveis do site → produtos do GranCRM. O site é a fonte da verdade: o CRM só
// recebe. Cada imóvel publicado vira um produto ativo (código CZ como
// `externalCode`, então reenviar atualiza em vez de duplicar); despublicado ou
// excluído, o produto é desativado. Roda em rodadas (src/instrumentation.ts, a
// cada 5 min): compara o corpo atual com o hash do último aceito e só manda o
// que mudou, com no máximo POR_RODADA chamadas (o CRM aceita 120/min por chave).
// Dados internos (captação, proprietário) nunca vão.
import "server-only";
import { createHash } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { armazenamento } from "@/lib/armazenamento";
import { configGranCRM, urlDoSite } from "@/lib/config";
import { conexao, type Db } from "@/lib/dados/conexao";
import { crmProdutos, fotos, imovelFotos, imoveis, usuarios } from "@/lib/dados/esquema";
import { TIPOS_CASA } from "@/lib/imoveis/caracteristicas";
import { formatarArea, formatarReais } from "@/lib/imoveis/formato";
import { ESPERAS_MIN } from "@/lib/interesse/crm";
import { routes } from "@/lib/routes";
import { desativarProduto, salvarProduto, type ConfigGranCRM, type Produto, type ResultadoProduto } from "./grancrm";

const MINUTO = 60_000;
export const POR_RODADA = 40;
const REMOVIDO = "removido";

export type ImovelParaCRM = {
  id: string;
  codigo: string;
  situacao: "rascunho" | "publicado" | "indisponivel";
  finalidade: "venda" | "locacao" | null;
  tipo: string | null;
  titulo: string;
  bairro: string;
  cidade: string;
  valor: number | null;
  valorLocacao: number | null;
  condominio: number | null;
  iptu: number | null;
  area: number | null;
  areaTotal: number | null;
  quartos: number | null;
  suites: number | null;
  banheiros: number | null;
  vagas: number | null;
  descricao: string;
  responsavel: string | null;
  capa: string | null;
};

const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

/** O produto do imóvel. Puro: testável sem rede. `urlFoto` dá o endereço público da capa. */
export function montarProduto(i: ImovelParaCRM, site: string, urlFoto: (chave: string) => string): Produto {
  const nome = `${i.codigo} · ${i.titulo.trim() || i.tipo || "Imóvel"}`;
  const local = [i.bairro, i.cidade].filter(Boolean).join(", ");
  const resumo = [i.tipo, i.finalidade === "locacao" ? "Locação" : i.finalidade === "venda" ? "Venda" : null, local].filter(Boolean).join(" · ");

  const casa = !!i.tipo && TIPOS_CASA.includes(i.tipo);
  const numeros = [
    i.quartos ? plural(i.quartos, "quarto", "quartos") + (i.suites ? ` (${plural(i.suites, "suíte", "suítes")})` : "") : null,
    i.banheiros ? plural(i.banheiros, "banheiro", "banheiros") : null,
    i.vagas ? plural(i.vagas, "vaga", "vagas") : null,
    i.area ? `${formatarArea(i.area)} construídos` : null,
    i.areaTotal && (casa || !i.area || i.areaTotal > i.area) ? `terreno ${formatarArea(i.areaTotal)}` : null,
  ].filter(Boolean);
  const valores = [
    i.valor ? `Venda: ${formatarReais(i.valor)}` : null,
    i.valorLocacao ? `Locação: ${formatarReais(i.valorLocacao)}/mês` : null,
    i.condominio ? `Condomínio: ${formatarReais(i.condominio)}/mês` : null,
    i.iptu ? `IPTU: ${formatarReais(i.iptu)}/ano` : null,
  ].filter(Boolean);

  const cabeca = [resumo, numeros.join(" · "), valores.join(" · "), i.responsavel ? `Corretor responsável: ${i.responsavel}` : ""].filter(Boolean).join("\n");
  const resto = 2000 - cabeca.length - 2;
  const texto = i.descricao.trim();
  const descricao = texto && resto > 40 ? `${cabeca}\n\n${texto.length > resto ? `${texto.slice(0, resto - 1).trimEnd()}…` : texto}` : cabeca;

  const publicado = i.situacao === "publicado";
  return {
    name: nome.length > 120 ? `${nome.slice(0, 119).trimEnd()}…` : nome,
    category: (i.tipo || "Imóvel").slice(0, 60),
    defaultPrice: (i.finalidade === "locacao" ? i.valorLocacao : (i.valor ?? i.valorLocacao)) ?? 0,
    description: descricao,
    externalCode: i.codigo,
    imageUrl: i.capa ? urlFoto(i.capa) : null,
    // Só o publicado tem página no site.
    link: publicado ? `${site}${routes.imovel(i.id)}` : null,
    active: publicado,
  };
}

const hashDe = (p: Produto) => createHash("sha256").update(JSON.stringify(p)).digest("hex");

async function lerImoveis(db: Db): Promise<ImovelParaCRM[]> {
  const capa = db
    .select({ imovelId: imovelFotos.imovelId, chave: fotos.chave })
    .from(imovelFotos)
    .innerJoin(fotos, eq(imovelFotos.fotoId, fotos.id))
    .where(eq(imovelFotos.ordem, 0))
    .as("capa");
  return db
    .select({
      id: imoveis.id,
      codigo: imoveis.codigo,
      situacao: imoveis.situacao,
      finalidade: imoveis.finalidade,
      tipo: imoveis.tipo,
      titulo: imoveis.titulo,
      bairro: imoveis.bairro,
      cidade: imoveis.cidade,
      valor: imoveis.valor,
      valorLocacao: imoveis.valorLocacao,
      condominio: imoveis.condominio,
      iptu: imoveis.iptu,
      area: imoveis.area,
      areaTotal: imoveis.areaTotal,
      quartos: imoveis.quartos,
      suites: imoveis.suites,
      banheiros: imoveis.banheiros,
      vagas: imoveis.vagas,
      descricao: imoveis.descricao,
      responsavel: usuarios.nome,
      capa: capa.chave,
    })
    .from(imoveis)
    .leftJoin(usuarios, eq(imoveis.responsavelId, usuarios.id))
    .leftJoin(capa, eq(capa.imovelId, imoveis.id))
    .orderBy(asc(imoveis.codigo));
}

type Tarefa = { codigo: string; enviar: (c: ConfigGranCRM, buscar: typeof fetch) => Promise<{ r: ResultadoProduto; hash: string }> };

/**
 * Uma rodada: o que mudou desde o último envio aceito, até `limite` chamadas. Devolve null sem
 * GRANCRM_API_KEY. `restantes` diz quantos ficaram para as próximas rodadas.
 */
export async function sincronizarImoveisCRM(
  opcoes: { db?: Db; agora?: number; buscar?: typeof fetch; env?: Record<string, string | undefined>; urlFoto?: (chave: string) => string; limite?: number } = {},
): Promise<{ enviados: number; desativados: number; falhas: number; restantes: number } | null> {
  const { db = conexao(), agora = Date.now(), buscar = fetch, env = process.env, limite = POR_RODADA } = opcoes;
  const c = configGranCRM(env);
  if (!c) return null;
  const urlFoto = opcoes.urlFoto ?? ((chave: string) => armazenamento().urlPublica(chave));
  const site = urlDoSite(env);

  const enviados = new Map((await db.select().from(crmProdutos)).map((p) => [p.codigo, p]));
  const lista = await lerImoveis(db);
  const noSite = new Set(lista.map((i) => i.codigo));
  const vencido = (codigo: string) => {
    const t = enviados.get(codigo)?.tentarEm;
    return !t || t.getTime() <= agora;
  };

  const tarefas: Tarefa[] = [];
  for (const i of lista) {
    // Rascunho ou indisponível que nunca foi ao CRM não vai; o que já foi é desativado.
    if (i.situacao !== "publicado" && !enviados.has(i.codigo)) continue;
    const p = montarProduto(i, site, urlFoto);
    const hash = hashDe(p);
    if (enviados.get(i.codigo)?.hash === hash || !vencido(i.codigo)) continue;
    tarefas.push({
      codigo: i.codigo,
      enviar: async (cfg, b) => {
        let r = await salvarProduto(cfg, p, b);
        // Foto recusada (link fora do ar, grande demais): vai sem foto.
        if (r.tipo === "recusado" && r.status === 400 && p.imageUrl) r = await salvarProduto(cfg, { ...p, imageUrl: null }, b);
        return { r, hash };
      },
    });
  }
  for (const [codigo, p] of enviados) {
    if (noSite.has(codigo) || p.hash === REMOVIDO || !vencido(codigo)) continue;
    if (!p.produtoId) {
      // Excluído antes de chegar ao CRM: nada a desativar.
      await db.update(crmProdutos).set({ hash: REMOVIDO, erro: null, tentarEm: null }).where(eq(crmProdutos.codigo, codigo));
      continue;
    }
    const id = p.produtoId;
    tarefas.push({
      codigo,
      enviar: async (cfg, b) => {
        const r = await desativarProduto(cfg, id, b);
        // Apagado à mão no CRM: já não está à venda.
        return { r: r.tipo === "recusado" && r.status === 404 ? { tipo: "ok", id } : r, hash: REMOVIDO };
      },
    });
  }

  const total = { enviados: 0, desativados: 0, falhas: 0, restantes: Math.max(0, tarefas.length - limite) };
  for (const t of tarefas.slice(0, limite)) {
    const { r, hash } = await t.enviar(c, buscar);
    const antes = enviados.get(t.codigo);
    if (r.tipo === "ok") {
      const dados = { produtoId: r.id, hash, sincronizadoEm: new Date(agora), tentativas: 0, tentarEm: null, erro: null };
      await db.insert(crmProdutos).values({ codigo: t.codigo, ...dados }).onConflictDoUpdate({ target: crmProdutos.codigo, set: dados });
      if (hash === REMOVIDO) total.desativados++;
      else total.enviados++;
      continue;
    }
    const tentativas = (antes?.tentativas ?? 0) + 1;
    // Recusa (nome repetido, dado inválido) espera o máximo: só uma edição no painel muda o resultado.
    const espera = r.tipo === "recusado" ? ESPERAS_MIN[ESPERAS_MIN.length - 1] : ESPERAS_MIN[Math.min(tentativas, ESPERAS_MIN.length) - 1];
    const dados = { tentativas, tentarEm: new Date(agora + espera * MINUTO), erro: r.motivo };
    await db.insert(crmProdutos).values({ codigo: t.codigo, ...dados }).onConflictDoUpdate({ target: crmProdutos.codigo, set: dados });
    console.error(`[grancrm] imóvel ${t.codigo} não sincronizado (${tentativas}ª tentativa): ${r.motivo}`);
    total.falhas++;
  }
  return total;
}
