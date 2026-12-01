// Limpeza diária agendada pela Vercel (vercel.json). Com CRON_SECRET definido, a
// Vercel manda `Authorization: Bearer <CRON_SECRET>` e só esse pedido passa. Sem
// ele, aceita só o agente do cron da Vercel: a rotina é idempotente e só apaga o
// que já venceu (fotos órfãs com mais de 24 h, sessões e links vencidos).
import { armazenamento } from "@/lib/armazenamento";
import { conexao } from "@/lib/dados/conexao";
import { sincronizarLeadsCRM } from "@/lib/interesse/crm";
import { sincronizarImoveisCRM } from "@/lib/integracoes/produtos";
import { executarLimpeza } from "@/lib/painel/limpeza";

export async function GET(request: Request) {
  const segredo = process.env.CRON_SECRET?.trim();
  const autorizado = segredo
    ? request.headers.get("authorization") === `Bearer ${segredo}`
    : (request.headers.get("user-agent") ?? "").startsWith("vercel-cron/");
  if (!autorizado) return new Response(null, { status: 401 });
  const r = await executarLimpeza(conexao(), armazenamento());
  // Leads que não chegaram ao GranCRM (CRM fora do ar, chave trocada): mais uma tentativa.
  const falha = (e: unknown) => ({ falha: e instanceof Error ? e.message : String(e) });
  const crm = await sincronizarLeadsCRM().catch(falha);
  const crmImoveis = await sincronizarImoveisCRM().catch(falha);
  return Response.json({ ok: true, ...r, crm, crmImoveis });
}
