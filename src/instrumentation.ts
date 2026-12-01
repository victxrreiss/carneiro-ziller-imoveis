// Na inicialização do servidor em produção, confere as variáveis de ambiente e
// agenda as rodadas do GranCRM: leads que não chegaram e imóveis que mudaram.
const INTERVALO_CRM_MS = 5 * 60_000;

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NODE_ENV !== "production") return;
  const { configGranCRM, validarConfigProducao } = await import("@/lib/config");
  for (const alerta of validarConfigProducao().alertas) console.error(`[config] ${alerta}`);

  // Nunca no `next build` (ele também passa por aqui): só o servidor no ar fala com o CRM.
  if (process.env.NEXT_PHASE === "phase-production-build" || !configGranCRM()) return;
  const { sincronizarLeadsCRM } = await import("@/lib/interesse/crm");
  const { sincronizarImoveisCRM } = await import("@/lib/integracoes/produtos");
  const falhou = (e: unknown) => console.error("[grancrm] rodada falhou:", e instanceof Error ? e.message : e);
  let emAndamento = false;
  const rodada = async () => {
    // Uma rodada lenta (CRM baixando fotos) não se sobrepõe à seguinte.
    if (emAndamento) return;
    emAndamento = true;
    try {
      await sincronizarLeadsCRM().catch(falhou);
      const r = await sincronizarImoveisCRM().catch(falhou);
      if (r && (r.enviados || r.desativados || r.falhas)) console.log(`[grancrm] imóveis: ${JSON.stringify(r)}`);
    } finally {
      emAndamento = false;
    }
  };
  // `unref`: o timer não segura o processo vivo no desligamento. A primeira rodada sai 1 min depois de subir.
  setTimeout(rodada, 60_000).unref();
  setInterval(rodada, INTERVALO_CRM_MS).unref();
}
