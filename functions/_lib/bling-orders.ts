import type { Env } from './types';
import { blingAccessToken } from './bling';
import { stockSchema, ensureOrderProductLinks } from './bling-stock';
import { normalizedCpf } from './cpf';
import { waitForBlingSlot,blingCooldown,BlingThrottleError } from './bling-rate-limit';
import { blingShipping } from './bling-shipping';

export async function retryPendingBlingOrders(env:Env){
 const row=await env.DB.prepare(`SELECT e.order_id FROM bling_order_exports e JOIN orders o ON o.id=e.order_id
  WHERE e.status IN ('error','pending') AND e.next_attempt_at IS NOT NULL AND datetime(e.next_attempt_at)<=CURRENT_TIMESTAMP
  AND e.attempts<12 AND o.status IN ('paid','preparing','shipped','delivered') ORDER BY e.next_attempt_at,e.order_id LIMIT 1`).first<{order_id:number}>();
 if(!row)return {processed:0};
 await exportPaidOrderToBling(env,row.order_id);
 return {processed:1};
}

export async function exportPaidOrderToBling(env:Env,orderId:number):Promise<void>{
 await stockSchema(env);
 await env.DB.prepare('CREATE TABLE IF NOT EXISTS bling_order_export_locks(order_id INTEGER PRIMARY KEY)').run();
 const lock=await env.DB.prepare('INSERT OR IGNORE INTO bling_order_export_locks(order_id) VALUES(?)').bind(orderId).run();
 if(!lock.meta.changes)return;
 try{await exportLocked(env,orderId);}finally{await env.DB.prepare('DELETE FROM bling_order_export_locks WHERE order_id=?').bind(orderId).run();}
}
async function exportLocked(env:Env,orderId:number){
 await env.DB.prepare("INSERT OR IGNORE INTO bling_order_exports(order_id,status) VALUES(?,'pending')").bind(orderId).run();
 const previous=await env.DB.prepare('SELECT status,error,attempts,next_attempt_at FROM bling_order_exports WHERE order_id=?').bind(orderId).first<{status:string;error:string|null;attempts:number;next_attempt_at:string|null}>();
 if(previous?.status==='sent')return;
 if(previous?.next_attempt_at&&Date.parse(previous.next_attempt_at)>Date.now())return;
 const order=await env.DB.prepare("SELECT o.*,c.name customer_name,c.email customer_email,c.phone customer_phone,c.cpf customer_profile_cpf FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.id=? AND o.status IN ('paid','preparing','shipped','delivered')").bind(orderId).first<any>();
 if(!order)return;
 const attempts=(previous?.attempts||0)+1;
 await env.DB.prepare('UPDATE bling_order_exports SET attempts=?,next_attempt_at=NULL,updated_at=CURRENT_TIMESTAMP WHERE order_id=?').bind(attempts,orderId).run();
 let posting=false,reconciliationAbsent=false;
 try{
  const token=await blingAccessToken(env);
  const api=async(path:string,payload?:unknown,method=payload?'POST':'GET')=>{
   await waitForBlingSlot(env);
   const r=await fetch('https://api.bling.com.br/Api/v3'+path,{method,redirect:'manual',signal:AbortSignal.timeout(15000),headers:{Authorization:`Bearer ${token}`,Accept:'application/json','Content-Type':'application/json'},body:payload?JSON.stringify(payload):undefined});
   const b:any=await r.json().catch(()=>({}));
   if(r.status===429)throw new BlingThrottleError(await blingCooldown(env,r,b.error?.period));
   if(!r.ok)throw new Error(`Bling HTTP ${r.status}: ${b.error?.message||'requisição recusada'} ${(b.error?.fields||[]).map((f:any)=>f.msg).filter(Boolean).join('; ')}`.slice(0,400));
   return b.data;
  };
  const found=await api('/pedidos/vendas?'+new URLSearchParams({'numerosLojas[]':order.order_number,limite:'100'}));
  if(!Array.isArray(found))throw new Error('Consulta de pedidos inválida');
  const matches=found.filter((r:any)=>r.numeroLoja===order.order_number);
  if(matches.length>1)throw new Error('Pedidos duplicados no Bling; confira manualmente.');
  if(matches.length===1){await sent(env,orderId,matches[0].id);return;}
  if(previous?.error?.startsWith('Envio incerto')){reconciliationAbsent=true;throw new Error(previous.error);}
  const cpf=normalizedCpf(order.customer_cpf||order.customer_profile_cpf);
  if(!cpf)throw new Error('CPF ausente ou inválido. Solicite ao cliente que complete os dados antes do envio ao Bling.');
  let items=await env.DB.prepare('SELECT i.*,l.bling_id FROM order_items i LEFT JOIN bling_stock_links l ON l.variant_id=i.variant_id WHERE i.order_id=?').bind(orderId).all<any>();
  if(items.results.some(i=>!i.bling_id)){
   await ensureOrderProductLinks(env,items.results.map(i=>i.variant_id));
   items=await env.DB.prepare('SELECT i.*,l.bling_id FROM order_items i LEFT JOIN bling_stock_links l ON l.variant_id=i.variant_id WHERE i.order_id=?').bind(orderId).all<any>();
  }
  if(!items.results.length||items.results.some(i=>!i.bling_id))throw new Error('Vincule todos os produtos do pedido ao Bling antes do envio.');
  let address:any={};try{address=JSON.parse(order.shipping_address_json||'{}')||{};}catch{}
  const shipping=blingShipping(order.shipping_method,address);
  const endereco={endereco:address.street,numero:address.number,complemento:address.complement,bairro:address.neighborhood,cep:String(address.postal_code||'').replace(/\D/g,''),municipio:address.city,uf:address.state};
  const contacts=await api('/contatos?'+new URLSearchParams({pesquisa:order.customer_email,criterio:'1',limite:'100'}));
  if(!Array.isArray(contacts))throw new Error('Consulta de contatos inválida');
  const exact=contacts.filter((c:any)=>String(c.email||'').toLowerCase()===order.customer_email.toLowerCase());
  if(exact.length>1)throw new Error('Contatos duplicados no Bling; confira manualmente.');
  let contactId=exact[0]?.id;
  if(!contactId){
   const byDocument=await api('/contatos?'+new URLSearchParams({numeroDocumento:cpf,criterio:'1',limite:'100'}));
   if(!Array.isArray(byDocument))throw new Error('Consulta de contatos inválida');
   const matching=byDocument.filter(c=>String(c.numeroDocumento||'').replace(/\D/g,'')===cpf);
   if(matching.length>1)throw new Error('Contatos duplicados no Bling; confira manualmente.');
   contactId=matching[0]?.id;
  }
  if(contactId){
   const detail=await api('/contatos/'+contactId);
   if(!detail?.nome||!detail?.tipo||!detail?.situacao)throw new Error('Não foi possível conferir os dados do contato no Bling.');
   if(detail.tipo!=='F')throw new Error('O contato no Bling não é pessoa física. Confira o cadastro manualmente.');
   const existingDocument=String(detail.numeroDocumento||'').replace(/\D/g,'');
   if(existingDocument && existingDocument!==cpf)throw new Error('O documento do contato no Bling diverge do CPF do pedido. Confira manualmente.');
   if(!existingDocument){
    const {id:ignored,...preserved}=detail;
    await api('/contatos/'+contactId,{...preserved,numeroDocumento:cpf},'PUT');
   }
  }else{const contact=await api('/contatos',{nome:order.customer_name,tipo:'F',situacao:'A',numeroDocumento:cpf,email:order.customer_email,telefone:order.customer_phone||undefined,endereco:address.street?{geral:endereco}:undefined});contactId=contact?.id;}
  if(!contactId)throw new Error('Contato não confirmado pelo Bling');
  const date=order.created_at.slice(0,10);
  const payload={numeroLoja:order.order_number,data:date,dataSaida:date,dataPrevista:date,contato:{id:contactId},desconto:{valor:order.discount_cents/100,unidade:'REAL'},transporte:{...shipping,frete:order.shipping_cents/100,etiqueta:address.street?{nome:order.customer_name,...endereco}:undefined},observacoesInternas:`Pagamento aprovado no site. Entrega: ${order.shipping_method}. ${address.preferred_delivery_date||''} ${address.preferred_delivery_time||''}`.trim(),itens:items.results.map(item=>{let p:any={};try{p=JSON.parse(item.personalization_json||'{}')||{};}catch{}return {produto:{id:item.bling_id},quantidade:item.quantity,valor:item.unit_price_cents/100,descricao:[item.product_name,p.finish&&`Acabamento: ${p.finish}`,p.color&&`Cor: ${p.color}`,p.size&&`Tamanho: ${p.size}`,p.children_model&&`Modelo: ${p.children_model}`,p.engraving_text&&`Gravação: ${p.engraving_text}`].filter(Boolean).join(' — ')};}),parcelas:[]};
  posting=true;
  const created=await api('/pedidos/vendas',payload);
  if(!created?.id)throw new Error('Bling não confirmou o número do pedido');
  await sent(env,orderId,created.id);
 }catch(error){
  const message=error instanceof Error?error.message:'Falha no envio';
  const uncertain=posting&&!/^Bling HTTP 4/.test(message);
  const temporary=error instanceof BlingThrottleError||/HTTP (?:429|5\d\d)|timeout|timed out|fetch failed|network/i.test(message);
  // A timed-out sale may already exist. The next run only reconciles it; it
  // cannot POST again while the uncertain marker is present.
  const wasUncertain=Boolean(previous?.error?.startsWith('Envio incerto'));
  const shouldRetry=attempts<12&&!reconciliationAbsent&&(temporary||uncertain);
  const seconds=Math.max(Math.min(3600,60*2**Math.min(attempts-1,6)),error instanceof BlingThrottleError?error.retryAfterSeconds:0);
  const next=shouldRetry?new Date(Date.now()+seconds*1000).toISOString():null;
  const marker=(uncertain||wasUncertain)&&!message.startsWith('Envio incerto')?'Envio incerto — conferir antes de repetir. ':'';
  await env.DB.prepare("UPDATE bling_order_exports SET status='error',error=?,next_attempt_at=?,updated_at=CURRENT_TIMESTAMP WHERE order_id=?").bind(marker+message,next,orderId).run();
 }
}
async function sent(env:Env,id:number,remoteId:number){await env.DB.prepare("UPDATE bling_order_exports SET status='sent',bling_order_id=?,error=NULL,next_attempt_at=NULL,updated_at=CURRENT_TIMESTAMP WHERE order_id=?").bind(remoteId,id).run();}
