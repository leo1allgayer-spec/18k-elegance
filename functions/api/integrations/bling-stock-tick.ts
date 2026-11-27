import type { Env } from "../../_lib/types";
import { apiError, json } from "../../_lib/http";
import { runStockSync } from "../../_lib/bling-stock";
import { verifyStockTick } from "../../_lib/stock-signature";
import { cleanupStalePendingOrders, reconcileExpiredCheckout } from '../../_lib/mercado-pago';
import { retryPendingBlingOrders } from '../../_lib/bling-orders';
import { syncBlingTracking } from '../../_lib/bling-tracking';

export const onRequest: PagesFunction<Env> = async ({ request, env }) => {
  if (request.method !== "POST") return apiError("Método não permitido.", 405);
  const timestamp = request.headers.get("X-Stock-Time") || "";
  const signature = request.headers.get("X-Stock-Signature") || "";
  if (!timestamp || !signature) return apiError("Acesso restrito.", 403);
  try {
    const control = await env.DB.prepare("SELECT secret FROM bling_stock_control WHERE id=1").first<{ secret: string }>();
    if (!control || !await verifyStockTick(control.secret, timestamp, signature)) return apiError("Acesso restrito.", 403);
    await env.DB.prepare("UPDATE bling_stock_control SET last_tick=CURRENT_TIMESTAMP WHERE id=1").run();
    const started=Date.now();
    let orders={processed:0};
    try { orders=await retryPendingBlingOrders(env); } catch { console.error('Bling order retry deferred'); }
    let tracking: Awaited<ReturnType<typeof syncBlingTracking>>={processed:0,updated:0};
    if(Date.now()-started<25000){
      try { tracking=await syncBlingTracking(env); } catch { console.error('Bling tracking sync deferred'); }
    }
    try { await reconcileExpiredCheckout(env); } catch { console.error('Checkout reconciliation deferred'); }
    try { await cleanupStalePendingOrders(env); } catch { console.error('Pending order cleanup deferred'); }
    if(Date.now()-started>45000)return json({ok:true,orders,tracking,stock_deferred:true});
    return json({ ok: true, orders, tracking, ...await runStockSync(env,45000) });
  } catch {
    return apiError("Sincronização indisponível. Consulte o painel administrativo.", 503);
  }
};
