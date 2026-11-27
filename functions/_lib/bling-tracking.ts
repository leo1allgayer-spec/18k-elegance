import type { Env } from './types';
import { blingAccessToken } from './bling';
import { waitForBlingSlot, blingCooldown, BlingThrottleError } from './bling-rate-limit';

type TrackingData = {
 id?: number;
 numeroLoja?: string;
 numeroPedidoLoja?: string;
 notaFiscal?: { id?: number };
 transporte?: { volumes?: { codigoRastreamento?: unknown }[] };
};

function codes(data: TrackingData): string[] {
 const volumes=data.transporte?.volumes;
 if(volumes!==undefined&&!Array.isArray(volumes))throw new Error('INVALID_VOLUMES');
 const found=new Set<string>();
 for(const volume of volumes||[]){
  const raw=volume?.codigoRastreamento;
  if(raw===undefined||raw===null||raw==='')continue;
  if(typeof raw!=='string')throw new Error('INVALID_TRACKING');
  const code=raw.replace(/\s/g,'').toUpperCase();
  // This storefront currently supports Correios codes only. Never import a URL
  // or silently pick one package when a shipment has multiple tracking codes.
  if(!/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(code))throw new Error('INVALID_TRACKING');
  found.add(code);
 }
 return [...found];
}

/** Bounded, read-only Bling polling. Only the matching local order is updated. */
export async function syncBlingTracking(env: Env) {
 const row=await env.DB.prepare(`SELECT o.id,o.order_number,e.bling_order_id FROM bling_order_exports e
  JOIN orders o ON o.id=e.order_id WHERE e.status='sent' AND e.bling_order_id IS NOT NULL
  AND o.shipping_method='correios' AND o.status IN ('paid','preparing','shipped')
  AND TRIM(COALESCE(o.tracking_code,''))=''
  AND (e.tracking_next_check_at IS NULL OR datetime(e.tracking_next_check_at)<=CURRENT_TIMESTAMP)
  ORDER BY COALESCE(e.tracking_checked_at,''),o.id DESC LIMIT 1`).first<{id:number;order_number:string;bling_order_id:number}>();
 if(!row)return {processed:0,updated:0};
 const next=new Date(Date.now()+15*60*1000).toISOString();
 const claim=await env.DB.prepare(`UPDATE bling_order_exports SET tracking_checked_at=CURRENT_TIMESTAMP,tracking_next_check_at=?,tracking_error=NULL
  WHERE order_id=? AND (tracking_next_check_at IS NULL OR datetime(tracking_next_check_at)<=CURRENT_TIMESTAMP)`)
  .bind(next,row.id).run();
 if(!claim.meta.changes)return {processed:0,updated:0};
 try{
  const token=await blingAccessToken(env);
  const get=async(path:string):Promise<TrackingData>=>{
   await waitForBlingSlot(env);
   const response=await fetch('https://api.bling.com.br/Api/v3'+path,{method:'GET',redirect:'manual',signal:AbortSignal.timeout(10000),headers:{Authorization:`Bearer ${token}`,Accept:'application/json'}});
   const body=await response.json<{data?:TrackingData;error?:{period?:string}}>().catch(()=>({data:undefined,error:undefined}));
   if(response.status===429)throw new BlingThrottleError(await blingCooldown(env,response,body.error?.period));
   if(!response.ok)throw new Error('BLING_HTTP_'+response.status);
   if(!body.data||typeof body.data!=='object')throw new Error('INVALID_RESPONSE');
   return body.data;
  };
  const sale=await get('/pedidos/vendas/'+row.bling_order_id);
  if(sale.id!==row.bling_order_id||sale.numeroLoja!==row.order_number)throw new Error('ORDER_MISMATCH');
  let tracking=codes(sale);
  const invoiceId=sale.notaFiscal?.id;
  if(!tracking.length&&Number.isSafeInteger(invoiceId)&&Number(invoiceId)>0){
   const invoice=await get('/nfe/'+invoiceId);
   if(invoice.id!==invoiceId||(invoice.numeroPedidoLoja&&invoice.numeroPedidoLoja!==row.order_number))throw new Error('INVOICE_MISMATCH');
   tracking=codes(invoice);
  }
  if(tracking.length>1)throw new Error('MULTIPLE_PACKAGES');
  if(!tracking.length)return {processed:1,updated:0};
  const saved=await env.DB.prepare(`UPDATE orders SET tracking_code=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND order_number=?
   AND shipping_method='correios' AND status IN ('paid','preparing','shipped') AND TRIM(COALESCE(tracking_code,''))=''`)
   .bind(tracking[0],row.id,row.order_number).run();
  return {processed:1,updated:Number(saved.meta.changes)>0?1:0};
 }catch(error){
  const message=error instanceof Error?error.message:'';
  const known=/^(?:BLING_HTTP_\d{3}|INVALID_VOLUMES|INVALID_TRACKING|INVALID_RESPONSE|ORDER_MISMATCH|INVOICE_MISMATCH|MULTIPLE_PACKAGES)$/;
  const code=error instanceof BlingThrottleError?'BLING_RATE_LIMIT':known.test(message)?message:'TRACKING_UNAVAILABLE';
  const retry=new Date(Date.now()+Math.max(900,error instanceof BlingThrottleError?error.retryAfterSeconds:0)*1000).toISOString();
  await env.DB.prepare('UPDATE bling_order_exports SET tracking_error=?,tracking_next_check_at=? WHERE order_id=?').bind(code,retry,row.id).run();
  return {processed:1,updated:0,error:code};
 }
}
