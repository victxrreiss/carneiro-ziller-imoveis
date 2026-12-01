// Leads do site → GranCRM. O lead já está salvo em `interesses` antes de qualquer
// envio; aqui ele vai para o CRM (1ª etapa do funil padrão) e a linha guarda o
// resultado. Falhou (CRM fora, timeout, chave errada)? Fica pendente e é tentado
// de novo a cada novo lead e na rotina diária (/api/cron/limpeza), com espera
// crescente. Nada de campo personalizado por enquanto (decisão do usuário,
// 01/12/2026): código, título e link do imóvel vão na descrição.
import "server-only";
import { and, eq, inArray, isNull, lte, or } from "drizzle-orm";
import { configGranCRM, urlDoSite } from "@/lib/config";
import { conexao, type Db } from "@/lib/dados/conexao";
import { imoveis, interesses, usuarios } from "@/lib/dados/esquema";
import { normalizar } from "@/lib/imoveis/formato";
import { criarLead, listarUsuarios, type ConfigGranCRM, type NovoLead, type UsuarioCRM } from "@/lib/integracoes/grancrm";
import { dataAsHora } from "@/lib/painel/datas";
import { routes } from "@/lib/routes";

const MINUTO = 60_000;
/** Espera antes da tentativa N+1 (N = tentativas já feitas). Depois da última, o lead vira `erro`. */
export const ESPERAS_MIN = [1, 5, 30, 120, 360, 1440, 1440, 1440] as const;
/** Quanto tempo uma linha fica travada enquanto o envio está em andamento. */
const TRAVA_MIN = 2;
/** Por rodada: o CRM aceita 120/min por chave; o site manda bem menos que isso. */
const POR_RODADA = 20;

export type DadosLead = {
  id: string;
  nome: string;
  telefone: string;
  email: string;
  observacoes: string;
  origem: string;
  codigo: string;
  pagina: string;
  criadoEm: Date;
  imovel: { id: string; titulo: string } | null;
  /** Nome do corretor responsável pelo imóvel no painel. */
  responsavel: string | null;
};

/** O corpo do lead para o CRM. Puro: testável sem rede. */
export function montarLead(d: DadosLead, site: string, usuariosCRM: readonly UsuarioCRM[]): NovoLead {
  const linhas: string[] = [];
  if (d.imovel || d.codigo) {
    linhas.push(`Interesse no imóvel ${d.codigo}${d.imovel?.titulo ? ` — ${d.imovel.titulo}` : ""}`);
    if (d.imovel) linhas.push(`${site}${routes.imovel(d.imovel.id)}`);
  } else {
    linhas.push("Mensagem pela página de contato do site.");
  }
  if (d.observacoes) linhas.push("", "Mensagem:", d.observacoes);
  if (d.responsavel) linhas.push("", `Corretor responsável no site: ${d.responsavel}`);
  linhas.push("", `Recebido pelo site em ${dataAsHora(d.criadoEm.toISOString())}.`);
  if (d.pagina) linhas.push(`Página: ${site}${d.pagina}`);

  const lead: NovoLead = {
    title: `${d.nome} · ${d.codigo || "Contato pelo site"}`.slice(0, 255),
    description: linhas.join("\n"),
    tags: ["Site", d.imovel || d.codigo ? "Interesse em imóvel" : "Página de contato"],
    contactName: d.nome,
    contactPhone: d.telefone.replace(/\D/g, ""),
    contactEmail: d.email,
  };
  const dono = d.responsavel ? usuarioDoCRM(d.responsavel, usuariosCRM) : undefined;
  if (dono) lead.assignedTo = dono;
  return lead;
}

/**
 * O usuário do CRM com o mesmo nome do corretor (sem acento, caixa nem espaço sobrando).
 * Só um ativo com esse nome; senão o lead vai sem dono e o CRM distribui.
 */
export function usuarioDoCRM(nome: string, lista: readonly UsuarioCRM[]): string | undefined {
  const alvo = normalizar(nome).replace(/\s+/g, " ").trim();
  const iguais = lista.filter((u) => u.ativo && normalizar(u.nome).replace(/\s+/g, " ").trim() === alvo);
  return iguais.length === 1 ? iguais[0].id : undefined;
}

// Usuários do CRM em memória por 10 min: nomes mudam pouco, e assim cada lead não custa duas chamadas.
let cacheUsuarios: { ate: number; lista: UsuarioCRM[] } | null = null;
async function usuariosDoCRM(c: ConfigGranCRM, buscar: typeof fetch, agora: number): Promise<UsuarioCRM[]> {
  if (cacheUsuarios && cacheUsuarios.ate > agora) return cacheUsuarios.lista;
  try {
    const lista = await listarUsuarios(c, buscar);
    cacheUsuarios = { ate: agora + 10 * MINUTO, lista };
    return lista;
  } catch (e) {
    // Sem a lista, o lead vai sem dono; não vale atrasar o envio por isso.
    console.error("[grancrm]", e instanceof Error ? e.message : e);
    return [];
  }
}
export function limparCacheUsuarios() {
  cacheUsuarios = null;
}

/**
 * Envia ao CRM os leads pendentes que já podem ser tentados (o recém-chegado inclusive).
 * Cada linha é travada antes do envio (`crm_tentar_em` no futuro), então duas rodadas ao
 * mesmo tempo não mandam o mesmo lead; e a `Idempotency-Key` (id do lead) cobre o resto.
 */
export async function sincronizarLeadsCRM(
  opcoes: { db?: Db; agora?: number; buscar?: typeof fetch; env?: Record<string, string | undefined> } = {},
): Promise<{ enviados: number; pendentes: number; erros: number } | null> {
  const { db = conexao(), agora = Date.now(), buscar = fetch, env = process.env } = opcoes;
  const c = configGranCRM(env);
  if (!c) return null;

  const vencidos = and(eq(interesses.crmSituacao, "pendente"), or(isNull(interesses.crmTentarEm), lte(interesses.crmTentarEm, new Date(agora))));
  const candidatos = await db.select({ id: interesses.id }).from(interesses).where(vencidos).orderBy(interesses.criadoEm).limit(POR_RODADA);
  if (!candidatos.length) return { enviados: 0, pendentes: 0, erros: 0 };

  const travados = await db
    .update(interesses)
    .set({ crmTentarEm: new Date(agora + TRAVA_MIN * MINUTO) })
    .where(and(vencidos, inArray(interesses.id, candidatos.map((x) => x.id))))
    .returning({ id: interesses.id });
  if (!travados.length) return { enviados: 0, pendentes: 0, erros: 0 };

  const linhas = await db
    .select({
      id: interesses.id,
      nome: interesses.nome,
      telefone: interesses.telefone,
      email: interesses.email,
      observacoes: interesses.observacoes,
      origem: interesses.origem,
      codigo: interesses.codigo,
      pagina: interesses.url,
      criadoEm: interesses.criadoEm,
      tentativas: interesses.crmTentativas,
      imovelId: imoveis.id,
      imovelTitulo: imoveis.titulo,
      responsavel: usuarios.nome,
    })
    .from(interesses)
    .leftJoin(imoveis, eq(interesses.imovelId, imoveis.id))
    .leftJoin(usuarios, eq(imoveis.responsavelId, usuarios.id))
    .where(inArray(interesses.id, travados.map((x) => x.id)))
    .orderBy(interesses.criadoEm);

  const site = urlDoSite(env);
  const equipe = linhas.some((l) => l.responsavel) ? await usuariosDoCRM(c, buscar, agora) : [];
  const total = { enviados: 0, pendentes: 0, erros: 0 };

  for (const l of linhas) {
    const lead = montarLead(
      { ...l, imovel: l.imovelId ? { id: l.imovelId, titulo: l.imovelTitulo ?? "" } : null },
      site,
      equipe,
    );
    const r = await criarLead(c, lead, l.id, buscar);
    const tentativas = l.tentativas + 1;
    if (r.tipo === "ok") {
      await db
        .update(interesses)
        .set({ crmSituacao: "enviado", crmLeadId: r.id, crmLeadNumero: r.numero, crmTentativas: tentativas, crmTentarEm: null, crmErro: null })
        .where(eq(interesses.id, l.id));
      total.enviados++;
      continue;
    }
    const desiste = r.tipo === "recusado" || tentativas > ESPERAS_MIN.length;
    console.error(`[grancrm] lead ${l.id} não enviado (${tentativas}ª tentativa): ${r.motivo}`);
    await db
      .update(interesses)
      .set({
        crmSituacao: desiste ? "erro" : "pendente",
        crmTentativas: tentativas,
        crmTentarEm: desiste ? null : new Date(agora + ESPERAS_MIN[tentativas - 1] * MINUTO),
        crmErro: r.motivo,
      })
      .where(eq(interesses.id, l.id));
    if (desiste) total.erros++;
    else total.pendentes++;
  }
  return total;
}

/** Volta um lead (com erro ou anterior à integração) para a fila, para a próxima rodada mandar. */
export async function reenviarLeadCRM(id: string, db: Db = conexao()): Promise<boolean> {
  const r = await db
    .update(interesses)
    .set({ crmSituacao: "pendente", crmTentativas: 0, crmTentarEm: null, crmErro: null })
    .where(and(eq(interesses.id, id), inArray(interesses.crmSituacao, ["erro", "anterior"])))
    .returning({ id: interesses.id });
  return r.length > 0;
}
