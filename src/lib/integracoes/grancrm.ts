// Cliente da API de entrada do GranCRM (https://api.grancrm.com.br/docs/integracao).
// Só o que o site usa: criar lead e listar usuários (para achar o corretor
// responsável). A chave vai no cabeçalho e nunca aparece em log nem em erro.
import "server-only";

export type ConfigGranCRM = { url: string; chave: string };

/** O que o site manda em `POST /api/external/v1/leads`. Campos fora da lista o CRM ignora. */
export type NovoLead = {
  title: string;
  description: string;
  tags: string[];
  contactName: string;
  /** Só dígitos, com o 55: o CRM deduplica o contato por igualdade exata. */
  contactPhone: string;
  contactEmail: string;
  assignedTo?: string;
};

/**
 * - `ok`: o CRM aceitou (201) ou já tinha esse lead pela mesma chave de idempotência (200).
 * - `tentar-de-novo`: rede, timeout, 409 (ainda processando), 429, 5xx, ou chave recusada (401/403:
 *   corrigida a chave, o lead ainda deve ir).
 * - `recusado`: o CRM rejeitou os dados (400/404/422); reenviar igual não adianta.
 */
export type ResultadoEnvio =
  | { tipo: "ok"; id: string; numero: number | null }
  | { tipo: "tentar-de-novo"; motivo: string }
  | { tipo: "recusado"; motivo: string };

const TEMPO_LIMITE_MS = 15_000;

function cabecalhos(c: ConfigGranCRM, extra: Record<string, string> = {}): Record<string, string> {
  return { Authorization: `Bearer ${c.chave}`, Accept: "application/json", ...extra };
}

/** Mensagem do envelope de erro do CRM, curta e sem eco de dados sensíveis. */
async function mensagemDe(r: Response): Promise<string> {
  try {
    const corpo = (await r.json()) as { message?: unknown };
    if (typeof corpo.message === "string") return `HTTP ${r.status}: ${corpo.message.slice(0, 200)}`;
  } catch {
    /* corpo não é JSON */
  }
  return `HTTP ${r.status}`;
}

/** `Idempotency-Key` = id do interesse: reenviar o mesmo lead (retry, timeout) não duplica no CRM. */
export async function criarLead(c: ConfigGranCRM, lead: NovoLead, chaveIdempotencia: string, buscar: typeof fetch = fetch): Promise<ResultadoEnvio> {
  let r: Response;
  try {
    r = await buscar(`${c.url}/api/external/v1/leads`, {
      method: "POST",
      headers: cabecalhos(c, { "Content-Type": "application/json", "Idempotency-Key": chaveIdempotencia }),
      body: JSON.stringify(lead),
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
  } catch (e) {
    return { tipo: "tentar-de-novo", motivo: e instanceof Error ? `rede: ${e.name}` : "rede" };
  }
  if (r.status === 200 || r.status === 201) {
    try {
      const corpo = (await r.json()) as { data?: { lead?: { id?: unknown; number?: unknown } } };
      const l = corpo.data?.lead;
      if (typeof l?.id === "string") return { tipo: "ok", id: l.id, numero: typeof l.number === "number" ? l.number : null };
    } catch {
      /* cai abaixo */
    }
    // Aceito, mas sem o id na resposta: tentar de novo com a mesma chave devolve o mesmo lead.
    return { tipo: "tentar-de-novo", motivo: `HTTP ${r.status} sem id do lead` };
  }
  const motivo = await mensagemDe(r);
  if (r.status === 400 || r.status === 404 || r.status === 422) return { tipo: "recusado", motivo };
  return { tipo: "tentar-de-novo", motivo };
}

export type UsuarioCRM = { id: string; nome: string; ativo: boolean };

/** `GET /api/external/v1/users` (escopo users:read). Sem e-mail: o pareamento é pelo nome. */
export async function listarUsuarios(c: ConfigGranCRM, buscar: typeof fetch = fetch): Promise<UsuarioCRM[]> {
  const r = await buscar(`${c.url}/api/external/v1/users`, { headers: cabecalhos(c), signal: AbortSignal.timeout(TEMPO_LIMITE_MS) });
  if (!r.ok) throw new Error(`GranCRM: usuários indisponíveis (${await mensagemDe(r)})`);
  const corpo = (await r.json()) as { data?: { users?: unknown } | unknown[] };
  // O envelope é { data: { users: [...] } }; aceita também a lista direto em `data`.
  const dados = corpo.data;
  const lista = Array.isArray(dados) ? dados : Array.isArray((dados as { users?: unknown })?.users) ? ((dados as { users: unknown[] }).users) : [];
  return lista.flatMap((u) => {
    const x = u as { id?: unknown; name?: unknown; active?: unknown };
    return typeof x.id === "string" && typeof x.name === "string" ? [{ id: x.id, nome: x.name, ativo: x.active !== false }] : [];
  });
}

/** O que o site manda em `POST /api/external/v1/products` (cria, ou atualiza pelo `externalCode`). */
export type Produto = {
  name: string;
  category: string;
  defaultPrice: number;
  description: string;
  externalCode: string;
  imageUrl: string | null;
  link: string | null;
  active: boolean;
};

export type ResultadoProduto = { tipo: "ok"; id: string } | { tipo: "tentar-de-novo"; motivo: string } | { tipo: "recusado"; status: number; motivo: string };

async function chamarProduto(c: ConfigGranCRM, caminho: string, metodo: "POST" | "PATCH", corpo: unknown, buscar: typeof fetch): Promise<ResultadoProduto> {
  let r: Response;
  try {
    r = await buscar(`${c.url}${caminho}`, {
      method: metodo,
      headers: cabecalhos(c, { "Content-Type": "application/json" }),
      body: JSON.stringify(corpo),
      // A foto o CRM baixa durante o pedido: espera um pouco mais.
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS * 2),
    });
  } catch (e) {
    return { tipo: "tentar-de-novo", motivo: e instanceof Error ? `rede: ${e.name}` : "rede" };
  }
  if (r.ok) {
    try {
      const d = ((await r.json()) as { data?: { product?: { id?: unknown }; id?: unknown } }).data;
      const id = d?.product?.id ?? d?.id;
      if (typeof id === "string") return { tipo: "ok", id };
    } catch {
      /* cai abaixo */
    }
    return { tipo: "tentar-de-novo", motivo: `HTTP ${r.status} sem id do produto` };
  }
  const motivo = await mensagemDe(r);
  if (r.status === 400 || r.status === 404 || r.status === 409 || r.status === 422) return { tipo: "recusado", status: r.status, motivo };
  return { tipo: "tentar-de-novo", motivo };
}

/** Cria o produto ou atualiza o de mesmo `externalCode` (escopo products:write). */
export const salvarProduto = (c: ConfigGranCRM, p: Produto, buscar: typeof fetch = fetch) => chamarProduto(c, "/api/external/v1/products", "POST", p, buscar);

/** Tira o produto de venda (imóvel excluído no site). */
export const desativarProduto = (c: ConfigGranCRM, id: string, buscar: typeof fetch = fetch) =>
  chamarProduto(c, `/api/external/v1/products/${encodeURIComponent(id)}`, "PATCH", { active: false }, buscar);
