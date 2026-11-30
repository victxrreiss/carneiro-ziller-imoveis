"use server";

// Server Actions de usuários (só ADMIN) e de Minha conta (qualquer usuário, só a própria conta).
import { revalidatePath } from "next/cache";
import { alterarPapel, convidar, definirRecebeContatos, definirVeDadosInternos, definirSenhaProvisoria, desativar, editarNome, reativar, reenviarConvite, trocarSenha, type ErrosTrocaSenha, type ErrosUsuario } from "@/lib/painel/contas";
import { ehAdmin, type UsuarioLogado } from "@/lib/painel/regras";
import { usuarioDaAcao } from "@/lib/painel/sessao";
import { painel } from "@/lib/routes";

async function admin(): Promise<UsuarioLogado | null> {
  const u = await usuarioDaAcao();
  return ehAdmin(u) ? u : null;
}

const txt = (v: unknown, max = 500) => (typeof v === "string" ? v.slice(0, max) : "");

const papelDe = (v: unknown) => (v === "admin" ? "admin" : "corretor") as "admin" | "corretor";

export async function convidarAction(nome: unknown, email: unknown, papel?: unknown): Promise<{ ok: true } | { ok: false; erros: ErrosUsuario }> {
  const u = await admin();
  if (!u) return { ok: false, erros: { nome: "Só o ADMIN convida usuários." } };
  const r = await convidar(u, txt(nome), txt(email), undefined, undefined, papelDe(papel));
  if (!r.ok) return r;
  revalidatePath(painel.usuarios);
  return { ok: true };
}

const ERROS_PAPEL = {
  proibido: "Você não pode mudar o seu próprio papel.",
  inexistente: "Usuário não encontrado.",
  "ultimo-admin": "Este é o último ADMIN ativo. Torne outra pessoa ADMIN antes de mudar o papel dele.",
} as const;

/** Nome e, quando vier, o papel (nunca o do próprio ADMIN). */
export async function editarUsuarioAction(
  id: unknown,
  nome: unknown,
  papel?: unknown,
  recebeContatos?: unknown,
  veDadosInternos?: unknown,
): Promise<{ ok: true } | { ok: false; erro: string; campo?: "papel" }> {
  const u = await admin();
  if (!u) return { ok: false, erro: "Só o ADMIN edita usuários." };
  const alvo = txt(id, 100);
  const r = await editarNome(alvo, txt(nome));
  if (!r.ok) return r;
  if (papel !== undefined && alvo !== u.id) {
    const p = await alterarPapel(u, alvo, papelDe(papel));
    if (!p.ok) {
      revalidatePath(painel.usuarios);
      return { ok: false, erro: ERROS_PAPEL[p.erro], campo: "papel" };
    }
  }
  if (typeof recebeContatos === "boolean") await definirRecebeContatos(u, alvo, recebeContatos);
  if (typeof veDadosInternos === "boolean") await definirVeDadosInternos(u, alvo, veDadosInternos);
  revalidatePath(painel.usuarios);
  return { ok: true };
}

export async function reenviarConviteAction(id: unknown): Promise<boolean> {
  const u = await admin();
  if (!u) return false;
  const ok = await reenviarConvite(u, txt(id, 100));
  if (ok) revalidatePath(painel.usuarios);
  return ok;
}

export async function desativarAction(id: unknown): Promise<boolean> {
  const u = await admin();
  if (!u) return false;
  const ok = await desativar(u, txt(id, 100));
  if (ok) revalidatePath(painel.usuarios);
  return ok;
}

export async function reativarAction(id: unknown): Promise<boolean> {
  const u = await admin();
  if (!u) return false;
  const ok = await reativar(txt(id, 100));
  if (ok) revalidatePath(painel.usuarios);
  return ok;
}

const ERROS_PROVISORIA = {
  proibido: "Só o ADMIN define senhas provisórias.",
  inexistente: "Usuário não encontrado.",
  desativado: "Reative o acesso antes de definir uma senha provisória.",
} as const;

export async function definirSenhaProvisoriaAction(id: unknown): Promise<{ ok: true; senha: string } | { ok: false; erro: string }> {
  const u = await admin();
  if (!u) return { ok: false, erro: ERROS_PROVISORIA.proibido };
  const r = await definirSenhaProvisoria(u, txt(id, 100));
  if (!r.ok) return { ok: false, erro: ERROS_PROVISORIA[r.erro] };
  revalidatePath(painel.usuarios);
  return r;
}

// ---------- Minha conta ----------

export async function salvarMeuNomeAction(nome: unknown): Promise<{ ok: true } | { ok: false; erro: string }> {
  const u = await usuarioDaAcao();
  const r = await editarNome(u.id, txt(nome));
  if (r.ok) revalidatePath("/painel", "layout");
  return r;
}

export async function trocarSenhaAction(atual: unknown, nova: unknown, confirmacao: unknown): Promise<{ ok: true } | { ok: false; erros: ErrosTrocaSenha }> {
  const u = await usuarioDaAcao();
  return await trocarSenha(u.id, txt(atual, 1000), txt(nova, 1000), txt(confirmacao, 1000));
}
