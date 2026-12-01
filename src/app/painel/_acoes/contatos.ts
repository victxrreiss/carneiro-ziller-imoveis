"use server";

// Server Action dos contatos: mandar de novo ao GranCRM um lead que deu erro ou
// que chegou antes da integração. Quem vê os contatos (todo usuário do painel) pode.
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { reenviarLeadCRM, sincronizarLeadsCRM } from "@/lib/interesse/crm";
import { podeEditar } from "@/lib/painel/regras";
import { usuarioDaAcao } from "@/lib/painel/sessao";
import { painel } from "@/lib/routes";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function reenviarAoCRMAction(id: unknown): Promise<void> {
  const u = await usuarioDaAcao();
  if (!podeEditar(u) || typeof id !== "string" || !UUID.test(id)) return;
  if (!(await reenviarLeadCRM(id))) return;
  // Envia já, depois da resposta; a tela mostra "pendente" até a próxima visita.
  after(() => sincronizarLeadsCRM().catch((e: unknown) => console.error("[grancrm]", e instanceof Error ? e.message : e)));
  revalidatePath(painel.contatos);
}
