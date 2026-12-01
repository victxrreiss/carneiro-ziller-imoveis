// POST /api/interesses — formulário "Tenho interesse" da página do imóvel.
// Contrato em src/lib/interesse/enviar.ts. Grava o lead e, depois de responder,
// manda para o GranCRM (com os pendentes que houver) e avisa por e-mail o
// corretor responsável, os ADMINs e LEADS_EMAIL.
import { after } from "next/server";
import { enviar } from "@/lib/painel/emails";
import { sincronizarLeadsCRM } from "@/lib/interesse/crm";
import { ipDoVisitante } from "@/lib/interesse/ip";
import { registrarInteresse } from "@/lib/interesse/servidor";

const STATUS = { dados: 422, imovel: 404, limite: 429 } as const;

export async function POST(request: Request) {
  let corpo: unknown;
  try {
    corpo = await request.json();
  } catch {
    return Response.json({ ok: false, erro: "dados" }, { status: 400 });
  }
  const ip = ipDoVisitante(request.headers);
  const r = await registrarInteresse(corpo && typeof corpo === "object" ? (corpo as Record<string, unknown>) : {}, ip);
  if (!r.ok) return Response.json({ ok: false, erro: r.erro }, { status: STATUS[r.erro] });

  after(async () => {
    try {
      await sincronizarLeadsCRM();
    } catch (e) {
      // O lead continua pendente no banco; a próxima rodada tenta de novo.
      console.error(`[interesses] envio ao GranCRM de ${r.id} falhou:`, e instanceof Error ? e.message : e);
    }
  });
  after(async () => {
    for (const aviso of r.avisos) {
      try {
        await enviar(aviso);
      } catch (e) {
        console.error(`[interesses] aviso de ${r.id} para ${aviso.para} não enviado:`, e instanceof Error ? e.message : e);
      }
    }
  });
  return Response.json({ ok: true, id: r.id }, { status: 201 });
}
