import type { Env } from "./types";
import { apiError, json, normalizeEmail, readJson, parseCookies } from "./http";
import { currentCustomer, hashPassword, sha256 } from "./auth";
import { uploadOwner, randomToken, orderCookie } from './guest-access';
import { calculateCorreiosQuotes, packageFor } from "./correios";
import { giftCardBalance, syncGiftPayment } from "./gift-cards";
import { reservationStatements, releaseCheckout, finalizeOrder } from './checkout-stock';
import { exportPaidOrderToBling } from './bling-orders';
import { normalizedCpf } from './cpf';
import { loyaltyOverview } from './loyalty';
import { sendLoyaltyNotification } from './loyalty-notifications';
import { sendStoreNotification } from './store-notifications';
import { motoboyPrice } from './motoboy';
import { validate as validateMotoboyDate } from '../../motoboy-calendar';

type CheckoutItem = { product_id?: number; variant_id?: number; quantity?: number; personalization?: { engraving_text?: string; name_count?: number; image_upload_id?: string; image_name?: string; size?: string } };
type CheckoutBody = {
  customer?: { name?: string; email?: string; phone?: string; cpf?: string };
  shipping?: {
    method?: "correios" | "motoboy" | "pickup"; service_code?: string;
    postal_code?: string; street?: string; number?: string; complement?: string;
    neighborhood?: string; city?: string; state?: string; preferred_delivery_date?: string; preferred_delivery_time?: string;
  };
  items?: CheckoutItem[];
  coupon?: string;
  payment_method?: "pix" | "other";
  gift_card_code?: string;
};

type ProductRow = {
  product_id: number; variant_id: number; name: string; sku: string;
  unit_price_cents: number; stock: number; category_slug: string | null; personalizable: number; piece_length: string | null; available_sizes: string | null;
  engraving_text_enabled: number; engraving_text_required: number; engraving_name_count_enabled: number; engraving_text_price_cents: number; engraving_image_enabled: number; engraving_image_price_cents: number;
  personalization_json: string | null; personalization_fee_cents: number; image_upload_id: string | null;
};

type MercadoPagoPreference = { id: string; init_point?: string; sandbox_init_point?: string };
type MercadoPagoPayment = {
  id: number; status: string; transaction_amount: number; external_reference?: string;
  metadata?: { order_id?: number; order_number?: string };
};
type MercadoPagoMethod = { id?: string; name?: string; payment_type_id?: string; status?: string };

const encoder = new TextEncoder();
const cents = (value: number) => Math.round(Number(value) * 100);

function validEmail(value: string) { return /^\S+@\S+\.\S+$/.test(value); }
function digits(value: string) { return value.replace(/\D/g, ""); }

async function mercadoPago<T>(env: Env, path: string, init: RequestInit = {}): Promise<T> {
  const token = env.MERCADO_PAGO_ACCESS_TOKEN?.trim();
  if (!token) throw new Error("MERCADO_PAGO_NOT_CONFIGURED");
  const response = await fetch(`https://api.mercadopago.com${path}`, {
    ...init,
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  const payload: Record<string, unknown> = await response.json<Record<string, unknown>>().catch(() => ({}));
  if (!response.ok) {
    console.error(JSON.stringify({ event: "mercado_pago_error", path, status: response.status, code: payload.error, message: payload.message, cause: payload.cause }));
    throw new Error(`MERCADO_PAGO_${response.status}`);
  }
  return payload as T;
}

async function customerId(env: Env, customer: NonNullable<CheckoutBody["customer"]>): Promise<number> {
  const email = normalizeEmail(customer.email || "");
  const existing = await env.DB.prepare("SELECT id FROM customers WHERE email = ? AND active = 1").bind(email).first<{ id: number }>();
  if (existing) {
    return existing.id;
  }
  const temporaryCredentials = await hashPassword(crypto.randomUUID());
  try {
    const result = await env.DB.prepare(`INSERT INTO customers(name,email,phone,password_hash,password_salt,cpf)
      VALUES(?,?,?,?,?,?)`).bind(customer.name!.trim(), email, customer.phone?.trim() || null,
      temporaryCredentials.hash, temporaryCredentials.salt,normalizedCpf(customer.cpf)).run();
    const id = Number(result.meta.last_row_id);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO carts(customer_id) VALUES(?)").bind(id),
      env.DB.prepare("INSERT INTO loyalty_accounts(customer_id) VALUES(?)").bind(id),
    ]);
    return id;
  } catch (error) {
    if (!String(error).includes("UNIQUE")) throw error;
    const concurrent = await env.DB.prepare("SELECT id FROM customers WHERE email=?").bind(email).first<{ id: number }>();
    if (!concurrent) throw error;
    return concurrent.id;
  }
}

async function resolveItems(env: Env, items: CheckoutItem[], owner: string): Promise<ProductRow[]> {
  if (!Array.isArray(items) || items.length > 50) throw new Error('INVALID_CART');
  const resolved: ProductRow[] = [];
  for (const item of items.slice(0, 50)) {
    if (!item || typeof item !== 'object') throw new Error('INVALID_CART');
    const quantity = Number(item.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20 || !item.product_id || !item.variant_id) {
      throw new Error("INVALID_CART");
    }
    const row = await env.DB.prepare(`SELECT p.id AS product_id, v.id AS variant_id, p.name, p.slug AS product_slug, v.sku,
      COALESCE(v.price_cents,p.price_cents) AS unit_price_cents, v.stock, c.slug AS category_slug, p.personalizable, p.piece_length, p.available_sizes,p.available_colors,p.available_finishes,p.children_models,p.name_count_max,
      p.engraving_text_enabled, p.engraving_text_required, p.engraving_name_count_enabled, p.engraving_text_price_cents, p.engraving_image_enabled, p.engraving_image_price_cents
      FROM products p JOIN product_variants v ON v.product_id=p.id LEFT JOIN categories c ON c.id=p.category_id
      WHERE p.id=? AND v.id=? AND p.active=1 AND v.active=1`).bind(item.product_id, item.variant_id).first<ProductRow>();
    if (!row || row.stock < quantity) throw new Error("OUT_OF_STOCK");
    const engravingText = item.personalization?.engraving_text?.trim() || "";
    const nameCount = Number(item.personalization?.name_count || 0);
    const finish=String((item.personalization as {finish?:string}|undefined)?.finish||'');
    const finishes:string[]=JSON.parse((row as ProductRow & {available_finishes:string}).available_finishes||'[]');
    if(finishes.length?!finishes.includes(finish):Boolean(finish))throw new Error('INVALID_PERSONALIZATION');
    const color=String((item.personalization as {color?:string}|undefined)?.color||'');
    const options=row as ProductRow & {available_colors:string;children_models:string;name_count_max:number};
    const colors:string[]=JSON.parse(options.available_colors||'[]');
    if(colors.length){
      if(!colors.includes(color))throw new Error('INVALID_PERSONALIZATION');
    }else if(color)throw new Error('INVALID_PERSONALIZATION');
    const childrenModel=String((item.personalization as {children_model?:string}|undefined)?.children_model||'');
    const childrenModels:string[]=JSON.parse(options.children_models||'[]');
    if(childrenModels.length){
      if(!childrenModels.includes(childrenModel))throw new Error('INVALID_PERSONALIZATION_NAMES');
    }else if(childrenModel)throw new Error('INVALID_PERSONALIZATION_NAMES');
    const imageUploadId = item.personalization?.image_upload_id?.trim() || "";
    const size = item.personalization?.size?.trim() || "";
    const requiresSize = row.category_slug === "linha-masculina";
    const allowedSizes: string[] = row.available_sizes !== null ? JSON.parse(row.available_sizes) : requiresSize ? (/pulseira/i.test(row.name) ? ["20 cm", "21 cm", "22 cm"] : ["60 cm", "70 cm"]) : [];
    if (allowedSizes.length && !allowedSizes.includes(size)) throw new Error("INVALID_SIZE");
    if (!allowedSizes.length && size) throw new Error("INVALID_SIZE");
    if (engravingText && !row.engraving_text_enabled) throw new Error("INVALID_PERSONALIZATION_TEXT");
    if (row.engraving_text_required && !engravingText) throw new Error("REQUIRED_PERSONALIZATION_TEXT");
    if (row.engraving_name_count_enabled) {
      const names = engravingText.split(',').map(name => name.trim()).filter(Boolean);
      const maxNames = options.name_count_max||6;
      if (!Number.isInteger(nameCount) || nameCount < 1 || nameCount > maxNames || names.length !== nameCount) throw new Error("INVALID_PERSONALIZATION_NAMES");
    } else if (nameCount) throw new Error("INVALID_PERSONALIZATION_NAMES");
    if (imageUploadId && !row.engraving_image_enabled) throw new Error("INVALID_PERSONALIZATION_IMAGE");
    if (engravingText.length > 80) throw new Error("INVALID_PERSONALIZATION");
    if (imageUploadId) {
      const upload = await env.DB.prepare("SELECT id FROM personalization_uploads WHERE id=? AND product_id=? AND order_id IS NULL AND owner_hash=? AND created_at>datetime('now','-30 days')")
        .bind(imageUploadId, row.product_id, owner).first();
      if (!upload) throw new Error("INVALID_PERSONALIZATION_IMAGE");
    }
    const fee = (engravingText ? row.engraving_text_price_cents : 0) + (imageUploadId ? row.engraving_image_price_cents : 0);
    const personalization = engravingText || imageUploadId || size || childrenModel || color || finish ? { finish:finish||null,color:color||null,children_model:childrenModel||null,engraving_text: engravingText || null, name_count: nameCount || null, image_upload_id: imageUploadId || null, image_name: item.personalization?.image_name?.slice(0, 160) || null, size: size || null } : null;
    resolved.push({ ...row, unit_price_cents: row.unit_price_cents + fee, stock: quantity, personalization_json: personalization ? JSON.stringify(personalization) : null, personalization_fee_cents: fee, image_upload_id: imageUploadId || null });
  }
  if (!resolved.length) throw new Error("EMPTY_CART");
  return resolved;
}

const FIRST_PURCHASE_COUPON = "PRIMEIRAELEGANCE";

async function firstPurchaseEligible(env: Env, customerId: number): Promise<boolean> {
  const purchase = await env.DB.prepare("SELECT id FROM orders WHERE customer_id=? AND status IN ('paid','preparing','shipped','delivered','refunded') LIMIT 1").bind(customerId).first();
  return !purchase;
}

async function calculateDiscount(env: Env, code: string | undefined, subtotal: number, customerId?: number, previewOnly = false) {
  if (!code?.trim()) return { cents: 0, couponId: null as number | null, code: null as string | null };
  const normalizedCode = code.trim().toUpperCase();
  if (normalizedCode === FIRST_PURCHASE_COUPON && (customerId ? !(await firstPurchaseEligible(env, customerId)) : !previewOnly)) throw new Error("FIRST_PURCHASE_USED");
  const coupon = await env.DB.prepare(`SELECT id,type,value,minimum_cents,max_uses,uses FROM coupons
    WHERE code=? COLLATE NOCASE AND active=1 AND (starts_at IS NULL OR starts_at<=CURRENT_TIMESTAMP)
    AND (expires_at IS NULL OR expires_at>=CURRENT_TIMESTAMP)`).bind(normalizedCode).first<{ id: number; type: "percent" | "fixed"; value: number; minimum_cents: number; max_uses: number | null; uses: number }>();
  if (!coupon || subtotal < coupon.minimum_cents || (coupon.max_uses != null && coupon.uses >= coupon.max_uses)) throw new Error("INVALID_COUPON");
  const discount = coupon.type === "percent" ? Math.floor(subtotal * coupon.value / 100) : coupon.value;
  return { cents: Math.min(discount, subtotal), couponId: coupon.id, code: normalizedCode };
}

export async function validateCartCoupon(request: Request, env: Env): Promise<Response> {
  const body = await readJson<{ code?: string; items?: CheckoutItem[] }>(request);
  const code = body.code?.trim().toUpperCase() || "";
  if (!code) return apiError("Digite o código do cupom.", 400, "INVALID_COUPON");
  try {
    const products = await resolveItems(env, body.items || [], await uploadOwner(request));
    const subtotal = products.reduce((sum, item) => sum + item.unit_price_cents * item.stock, 0);
    const customer = await currentCustomer(request, env);
    const requiresEligibilityCheck = code === FIRST_PURCHASE_COUPON && !customer;
    const discount = await calculateDiscount(env, code, subtotal, customer?.id, requiresEligibilityCheck);
    return json({ ok: true, coupon: { code, discount_cents: discount.cents, requires_eligibility_check: requiresEligibilityCheck }, subtotal_cents: subtotal, total_cents: subtotal - discount.cents });
  } catch (error) {
    const code = error instanceof Error ? error.message : "INVALID_COUPON";
    if (code === "FIRST_PURCHASE_USED") return apiError("Esta conta já possui uma compra. O cupom PRIMEIRAELEGANCE é exclusivo para a primeira compra.", 400, code);
    if (code === "INVALID_COUPON") return apiError("Cupom inválido, expirado ou indisponível para este pedido.", 400, code);
    return apiError("Não foi possível validar o cupom com esta sacola.", 400, 'INVALID_CART');
  }
}

export async function createMercadoPagoCheckout(request: Request, env: Env): Promise<Response> {
  if (!env.MERCADO_PAGO_ACCESS_TOKEN) return apiError("O Mercado Pago ainda não está configurado.", 503, "PAYMENT_NOT_CONFIGURED");
  const body = await readJson<CheckoutBody>(request);
  if (!['pickup','correios','motoboy'].includes(body.shipping?.method || 'pickup')) return apiError('Forma de entrega inválida.');
  if (body.payment_method && !['pix','other'].includes(body.payment_method)) return apiError('Forma de pagamento inválida.');
  const customer = body.customer || {};
  const email = normalizeEmail(customer.email || "");
  const cpf=normalizedCpf(customer.cpf);
  if ((customer.name?.trim().length || 0) < 2 || (customer.name?.length || 0) > 150 || email.length>254 || !validEmail(email) || digits(customer.phone || "").length < 10 || digits(customer.phone || '').length>13 || !cpf) {
    return apiError("Revise nome, e-mail, CPF e celular.", 400, "INVALID_CUSTOMER");
  }
  let products: ProductRow[];
  try { products = await resolveItems(env, body.items || [], await uploadOwner(request)); }
  catch (error) {
    const code = error instanceof Error ? error.message : "INVALID_CART";
    if (code === "OUT_OF_STOCK") return apiError("Um produto ficou sem estoque. Atualize a sacola.", 409, code);
    if (code === "INVALID_SIZE") return apiError("Revise o tamanho da peça na página do produto e adicione-a novamente à sacola.", 400, code);
    if (code === "REQUIRED_PERSONALIZATION_TEXT") return apiError("Preencha os dados obrigatórios da personalização antes de finalizar.", 400, code);
    if (code === "INVALID_PERSONALIZATION_NAMES") return apiError("Informe a quantidade selecionada de nomes, separados por vírgula e na ordem da gravação.", 400, code);
    if (code === "INVALID_PERSONALIZATION_IMAGE") return apiError("A foto não está disponível para esta compra. Volte ao produto e envie a imagem novamente neste navegador.", 400, code);
    if (code.startsWith("INVALID_PERSONALIZATION")) return apiError("Revise os dados da fotogravação.", 400, code);
    return apiError("A sacola contém itens inválidos.", 400, 'INVALID_CART');
  }
  const subtotal = products.reduce((sum, item) => sum + item.unit_price_cents * item.stock, 0);
  const id = await customerId(env, customer);
  const authenticated=await currentCustomer(request,env);
  if(authenticated?.id===id)await env.DB.prepare('UPDATE customers SET cpf=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').bind(cpf,id).run();
  if (body.gift_card_code) {
    const signedIn = await currentCustomer(request, env);
    if (!signedIn || signedIn.id !== id) return apiError("Entre na conta correspondente ao e-mail do pedido para usar o cartão.",401);
  }
  const automaticFirstPurchase = !body.coupon?.trim() && await firstPurchaseEligible(env, id);
  const couponCode = body.coupon?.trim() || (automaticFirstPurchase ? FIRST_PURCHASE_COUPON : undefined);
  let discount: Awaited<ReturnType<typeof calculateDiscount>>;
  try { discount = await calculateDiscount(env, couponCode, subtotal, id); }
  catch (error) {
    const code = error instanceof Error ? error.message : "INVALID_COUPON";
    return apiError(code === "FIRST_PURCHASE_USED" ? "O cupom de primeira compra já foi utilizado." : "O cupom informado não é válido.", 400, code === 'FIRST_PURCHASE_USED' ? code : 'INVALID_COUPON');
  }
  const shippingMethod = body.shipping?.method || "pickup";
  let loyaltyRewardId:number|null=null;
  const benefitCustomer=await currentCustomer(request,env);
  if(!body.coupon?.trim()&&benefitCustomer?.id===id){
    const loyalty=await loyaltyOverview(env,id),reward=loyalty.rewards.find(r=>r.status==='available');
    if(reward){const rewardCents=Math.floor(subtotal*reward.percent/100);if(rewardCents>discount.cents){loyaltyRewardId=reward.id;discount={cents:rewardCents,couponId:null,code:reward.kind==='loyalty'?'FIDELIDADE15':'ANIVERSARIO10'};}}
  }
  if (shippingMethod !== 'pickup') {
    const address=body.shipping!;
    if (digits(address.postal_code||'').length!==8 || !/^[A-Za-z]{2}$/.test(address.state||'') ||
      ![address.street,address.number,address.neighborhood,address.city].every(v=>typeof v==='string'&&v.trim().length>0&&v.length<=200))
      return apiError('Preencha o endereço de entrega completo.');
  }
  let shippingCents = 0;
  let shippingPackage: Awaited<ReturnType<typeof packageFor>>|undefined;
  if (shippingMethod === "motoboy") {
    const city = (body.shipping?.city || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
    const rate=await motoboyPrice(env,city);
    if (rate===undefined) return apiError("Para esta cidade, solicite a cotação do motoboy pelo WhatsApp ou selecione Correios.", 400, "MOTOBOY_QUOTE_REQUIRED");
    shippingCents=rate;
  } else if (shippingMethod === "correios") {
    try {
      const quotes = await calculateCorreiosQuotes(env, body.shipping?.postal_code || "", body.items || []);
      const selected = quotes.find(quote => quote.code === body.shipping?.service_code);
      if (!selected) return apiError("Selecione PAC ou SEDEX novamente.", 400, "INVALID_SHIPPING_QUOTE");
      shippingCents = selected.price_cents;
      shippingPackage=await packageFor(env,body.items||[]);
    } catch {
      return apiError("Não foi possível confirmar o frete dos Correios.", 502, "SHIPPING_PROVIDER_ERROR");
    }
  }
  const pixSelected = body.payment_method === "pix";
  let pixBase = subtotal - discount.cents;
  if (pixSelected && body.gift_card_code) {
    const gift = await giftCardBalance(env, body.gift_card_code.trim().toUpperCase());
    pixBase = Math.max(0,pixBase-(gift?.balance_cents||0));
  }
  const pixDiscount = pixSelected ? Math.round(pixBase * 5 / 100) : 0;
  discount.cents += pixDiscount;
  let paymentMethods: {installments:number;excluded_payment_methods?:{id:string}[];excluded_payment_types?:{id:string}[];default_payment_method_id?:string} = {installments:6};
  if (pixSelected) {
    try {
      const methods = await mercadoPago<MercadoPagoMethod[]>(env,"/v1/payment_methods");
      if (!methods.some(method=>method.id==="pix"&&method.status==="active")) return apiError("Pix indisponível no momento. Selecione outra forma de pagamento.",503);
      paymentMethods = {
        installments:1,default_payment_method_id:"pix",
        excluded_payment_methods:methods.filter(method=>method.id&&method.id!=="pix"&&method.payment_type_id!=="account_money").map(method=>({id:method.id!})),
        excluded_payment_types:[...new Set(methods.map(method=>method.payment_type_id).filter((type):type is string=>Boolean(type)&&type!=="bank_transfer"&&type!=="account_money"))].map(id=>({id}))
      };
    } catch { return apiError("Não foi possível confirmar a disponibilidade do Pix. Tente novamente.",503); }
  }
  const total = subtotal - discount.cents + shippingCents;
  if (total < 1) return apiError("O total do pedido é inválido.");
  const orderNumber = `ELG-${crypto.randomUUID().replaceAll('-','').toUpperCase()}`;
  const expiresAt = new Date(Date.now()+30*60*1000).toISOString();
  const preferredDate=shippingMethod==='motoboy'?String(body.shipping?.preferred_delivery_date||''):'';
  const preferredTime=shippingMethod==='motoboy'?String(body.shipping?.preferred_delivery_time||''):'';
  const deliveryError=validateMotoboyDate(preferredDate,preferredTime);
  if(deliveryError)return apiError(deliveryError,400,'INVALID_DELIVERY_PREFERENCE');
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo'}).format(new Date());
  if (preferredDate && (!/^\d{4}-\d{2}-\d{2}$/.test(preferredDate)||!Number.isFinite(Date.parse(preferredDate+'T12:00:00Z'))||new Date(preferredDate+'T12:00:00Z').toISOString().slice(0,10)!==preferredDate||preferredDate<today)) return apiError('Revise a data preferida para receber por motoboy.',400,'INVALID_DELIVERY_PREFERENCE');
  if (preferredTime && (!/^([01]\d|2[0-3]):[0-5]\d$/.test(preferredTime)||!preferredDate)) return apiError('Informe uma data e um horário válidos para a preferência de entrega.',400,'INVALID_DELIVERY_PREFERENCE');
  const address = shippingMethod === "pickup" ? null : JSON.stringify({...body.shipping,shipping_package:shippingPackage,service_code:shippingMethod==='correios'?body.shipping?.service_code:undefined,preferred_delivery_date:preferredDate||undefined,preferred_delivery_time:preferredTime||undefined});
  const orderResult = await env.DB.prepare(`INSERT INTO orders(order_number,customer_id,status,subtotal_cents,discount_cents,shipping_cents,total_cents,shipping_method,shipping_address_json,coupon_id,customer_cpf)
    VALUES(?,?,'pending_payment',?,?,?,?,?,?,?,?)`).bind(orderNumber, id, subtotal, discount.cents, shippingCents, total, shippingMethod, address, discount.couponId,cpf).run();
  const orderId = Number(orderResult.meta.last_row_id);
  const accessToken = randomToken();
  const accessHeaders = {'Set-Cookie':orderCookie(orderNumber,accessToken)};
  let giftCents = 0;
  if (body.gift_card_code) {
    const card = await giftCardBalance(env, body.gift_card_code.trim().toUpperCase());
    if (!card || card.balance_cents < 1) {
      await env.DB.prepare("UPDATE orders SET status='cancelled' WHERE id=?").bind(orderId).run();
      return apiError("Cartão inválido, sem saldo ou ainda não liberado.");
    }
    giftCents = Math.min(total,card.balance_cents);
    // A reserva e o débito são atômicos: o trigger impede uso simultâneo além do saldo.
    try {
      await env.DB.batch([
        env.DB.prepare("INSERT INTO gift_card_uses(order_id,gift_card_id,amount_cents) VALUES(?,?,?)").bind(orderId,card.id,giftCents),
        env.DB.prepare("UPDATE orders SET gift_card_cents=? WHERE id=?").bind(giftCents,orderId)
      ]);
    } catch {
      await env.DB.prepare("UPDATE orders SET status='cancelled' WHERE id=?").bind(orderId).run();
      return apiError("O saldo mudou. Consulte o cartão e tente novamente.",409);
    }
  }
  const payable = total - giftCents;
  try { await env.DB.batch([
    env.DB.prepare('INSERT INTO checkout_security(order_id,expires_at,access_token_hash) VALUES(?,?,?)').bind(orderId,expiresAt,await sha256(accessToken)),
    ...reservationStatements(env,orderId,products),
    ...(loyaltyRewardId?[env.DB.prepare('INSERT INTO loyalty_reward_uses(reward_id,order_id) VALUES(?,?)').bind(loyaltyRewardId,orderId)]:[]),
    ...products.map(item => env.DB.prepare(`INSERT INTO order_items(order_id,product_id,variant_id,product_name,sku,unit_price_cents,quantity,personalization_json,personalization_fee_cents)
      VALUES(?,?,?,?,?,?,?,?,?)`).bind(orderId, item.product_id, item.variant_id, item.name, item.sku, item.unit_price_cents, item.stock, item.personalization_json, item.personalization_fee_cents)),
    env.DB.prepare("INSERT INTO payments(order_id,provider,status,amount_cents) VALUES(?,?,'pending',?)").bind(orderId, payable ? "mercado_pago" : "gift_card", payable),
  ]); } catch (error) {
    await releaseCheckout(env,orderId);
    if(String(error).includes('loyalty_reward')||String(error).includes('INVALID_LOYALTY_REWARD'))return apiError('O benefício já está vinculado a outro pagamento. Confira seus pedidos.',409,'LOYALTY_REWARD_UNAVAILABLE');
    if (String(error).includes('OUT_OF_STOCK')) return apiError('Um produto acabou de ficar indisponível. Atualize a sacola.',409,'OUT_OF_STOCK');
    if (String(error).includes('INVALID_PERSONALIZATION_IMAGE')) return apiError('Envie novamente a imagem da personalização.',409,'INVALID_PERSONALIZATION_IMAGE');
    throw error;
  }
  const origin = new URL(request.url).origin;
  if (!payable) {
    await env.DB.batch([
      env.DB.prepare('INSERT OR IGNORE INTO finalized_orders(order_id) VALUES(?)').bind(orderId),
      env.DB.prepare("UPDATE payments SET status='approved' WHERE order_id=?").bind(orderId),
      env.DB.prepare("UPDATE gift_card_uses SET status='spent' WHERE order_id=?").bind(orderId),
    ]);
    try { await exportPaidOrderToBling(env, orderId); }
    catch (error) { console.error("Bling order export failed", orderId, String(error)); }
    return json({ok:true,order_number:orderNumber,checkout_url:origin+"/pagamento-retorno.html?status=success&pedido="+encodeURIComponent(orderNumber)},201,accessHeaders);
  }
  const preferenceBody = {
    expires: true,
    expiration_date_from: new Date().toISOString(),
    expiration_date_to: expiresAt,
    items: [{
      id: orderNumber,
      title: discount.cents ? "Pedido Elegance 18K (" + discount.code + ")" : "Pedido Elegance 18K",
      quantity: 1,
      currency_id: "BRL",
      unit_price: payable / 100,
    }],
    payer: { name: customer.name!.trim(), email, phone: { number: digits(customer.phone || "") }, identification: { type: "CPF", number: digits(customer.cpf || "") } },
    external_reference: orderNumber,
    metadata: { order_id: orderId, order_number: orderNumber },
    back_urls: {
      success: `${origin}/pagamento-retorno.html?status=success&pedido=${encodeURIComponent(orderNumber)}`,
      pending: `${origin}/pagamento-retorno.html?status=pending&pedido=${encodeURIComponent(orderNumber)}`,
      failure: `${origin}/pagamento-retorno.html?status=failure&pedido=${encodeURIComponent(orderNumber)}`,
    },
    auto_return: "approved",
    notification_url: `${origin}/api/payments/mercado-pago/webhook`,
    statement_descriptor: "ELEGANCE18K",
    payment_methods: paymentMethods,
  };
  try {
    const preference = await mercadoPago<MercadoPagoPreference>(env, "/checkout/preferences", {
      method: "POST",
      headers: { "X-Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify(preferenceBody),
    });
    await env.DB.prepare("UPDATE payments SET provider_order_id=?,updated_at=CURRENT_TIMESTAMP WHERE order_id=?")
      .bind(preference.id, orderId).run();
    const checkoutUrl = env.MERCADO_PAGO_ACCESS_TOKEN.trim().startsWith("TEST-") ? preference.sandbox_init_point : preference.init_point;
    if (!checkoutUrl) throw new Error("MERCADO_PAGO_WITHOUT_URL");
    if(giftCents)await env.DB.prepare("UPDATE orders SET gift_checkout_url=? WHERE id=?").bind(checkoutUrl,orderId).run();
    return json({ ok: true, order_number: orderNumber, checkout_url: checkoutUrl }, 201, accessHeaders);
  } catch (error) {
    if (/^MERCADO_PAGO_4\d\d$/.test(error instanceof Error ? error.message : '')) await releaseCheckout(env,orderId);
    await env.DB.batch([
      // Só libera quando o provedor recusou a criação; timeout pode ter criado a preferência.
      ...(/^MERCADO_PAGO_4\d\d$/.test(error instanceof Error?error.message:"")?[env.DB.prepare("UPDATE gift_card_uses SET status='released' WHERE order_id=? AND status='reserved'").bind(orderId)]:[]),
      env.DB.prepare("UPDATE orders SET status='cancelled',updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(orderId),
      env.DB.prepare("UPDATE payments SET status='error',raw_status=?,updated_at=CURRENT_TIMESTAMP WHERE order_id=?")
        .bind(error instanceof Error ? error.message : "unknown", orderId),
    ]);
    return apiError("Não foi possível iniciar o pagamento. Tente novamente.", 502, "PAYMENT_PROVIDER_ERROR");
  }
}

function hex(bytes: ArrayBuffer) { return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, "0")).join(""); }

async function validWebhookSignature(request: Request, secret: string, dataId: string) {
  const signature = request.headers.get("x-signature") || "";
  const requestId = request.headers.get("x-request-id") || "";
  const values = Object.fromEntries(signature.split(",").map(part => part.trim().split("=", 2)));
  if (!values.ts || !values.v1 || !requestId) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, encoder.encode(`id:${dataId};request-id:${requestId};ts:${values.ts};`)));
  const left = encoder.encode(expected.toLowerCase()), right = encoder.encode(values.v1.toLowerCase());
  if (left.length !== right.length) return false;
  let mismatch = 0; for (let index = 0; index < left.length; index++) mismatch |= left[index] ^ right[index];
  return mismatch === 0;
}

export async function mercadoPagoWebhook(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const body: { type?: string; data?: { id?: string | number } } = await request.clone()
    .json<{ type?: string; data?: { id?: string | number } }>().catch(() => ({}));
  const dataId = String(url.searchParams.get("data.id") || body.data?.id || "");
  const type = url.searchParams.get("type") || body.type || "";
  if (type !== "payment" || !/^\d+$/.test(dataId)) return json({ ok: true, ignored: true });
  if (!env.MERCADO_PAGO_WEBHOOK_SECRET || !(await validWebhookSignature(request, env.MERCADO_PAGO_WEBHOOK_SECRET, dataId))) {
    return apiError("Assinatura inválida.", 401, "INVALID_SIGNATURE");
  }
  const payment = await mercadoPago<MercadoPagoPayment>(env, `/v1/payments/${dataId}`);
  return applyMercadoPagoPayment(env,payment);
}

export async function applyMercadoPagoPayment(env: Env, payment: MercadoPagoPayment): Promise<Response> {
  if (await syncGiftPayment(env,payment)) return json({ok:true});
  const order = await env.DB.prepare("SELECT id,status,total_cents,gift_card_cents,customer_id,coupon_id FROM orders WHERE order_number=?")
    .bind(payment.external_reference || "").first<{ id: number; status: string; total_cents: number; gift_card_cents:number; customer_id: number; coupon_id: number | null }>();
  if (!order || cents(payment.transaction_amount) !== order.total_cents-order.gift_card_cents) return apiError("Pagamento não corresponde ao pedido.", 409, "PAYMENT_MISMATCH");
  const mapped = payment.status === "approved" ? "paid" : ["refunded", "charged_back"].includes(payment.status) ? "refunded" : ["cancelled", "rejected"].includes(payment.status) ? "cancelled" : "pending_payment";
  const paymentStatus = payment.status === "approved" ? "approved" : payment.status;
  await env.DB.prepare("UPDATE payments SET provider_payment_id=?,status=?,raw_status=?,updated_at=CURRENT_TIMESTAMP WHERE order_id=?")
    .bind(String(payment.id), paymentStatus, payment.status, order.id).run();
  if (mapped === "paid" && !["paid","preparing","shipped","delivered","refunded"].includes(order.status)) {
    try { await finalizeOrder(env,order.id); }
    catch(error) {
      if (!/OUT_OF_STOCK|RESERVATION_RELEASED/.test(String(error))) throw error;
      await env.DB.prepare("UPDATE orders SET status='payment_review',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status NOT IN ('paid','preparing','shipped','delivered','refunded')").bind(order.id).run();
      return json({ok:true,review_required:true});
    }
  }
  if (mapped === "paid") {
    try { await sendStoreNotification(env,order.id); }
    catch(error){console.error('Store notification failed',order.id,String(error));}
    try { await sendLoyaltyNotification(env,order.id); }
    catch(error){console.error('Loyalty notification failed',order.id,String(error));}
    // Do not let a temporary ERP failure invalidate an approved payment. A later
    // payment notification can retry an export that was not marked as sent.
    try { await exportPaidOrderToBling(env, order.id); }
    catch (error) { console.error("Bling order export failed", order.id, String(error)); }
  } else if (mapped === "refunded") {
    await env.DB.batch([
      env.DB.prepare("UPDATE orders SET status='refunded',updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(order.id),
      env.DB.prepare("UPDATE gift_card_uses SET status='released' WHERE order_id=? AND status!='released'").bind(order.id)
    ]);
  } else {
    await env.DB.prepare("UPDATE orders SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('pending_payment','cancelled')").bind(mapped, order.id).run();
  }
  console.log(JSON.stringify({ event: "mercado_pago_webhook", payment_id: payment.id, order_id: order.id, status: payment.status }));
  return json({ ok: true });
}

export async function publicPaymentStatus(request: Request, env: Env): Promise<Response> {
  const orderNumber = new URL(request.url).searchParams.get("pedido")?.trim() || "";
  if (!/^ELG-[A-Z0-9-]+$/.test(orderNumber)) return apiError("Pedido inválido.");
  const customer = await currentCustomer(request,env);
  const token=parseCookies(request)[`elegance_order_${orderNumber}`]||'';
  const tokenHash=/^[a-f0-9]{64}$/.test(token)?await sha256(token):'';
  const order = await env.DB.prepare(`SELECT o.order_number,o.status,o.total_cents,o.shipping_method,o.tracking_code,o.created_at
    FROM orders o LEFT JOIN checkout_security s ON s.order_id=o.id WHERE o.order_number=?
    AND (o.customer_id=? OR ?='admin' OR (s.access_token_hash=? AND datetime(o.created_at)>datetime('now','-30 days')))`)
    .bind(orderNumber,customer?.id||-1,customer?.role||'',tokenHash).first();
  return order ? json({ ok: true, order }) : apiError("Pedido não encontrado.", 404, "NOT_FOUND");
}

export async function reconcileExpiredCheckout(env: Env): Promise<void> {
  await env.DB.prepare('DELETE FROM request_limits WHERE expires_at < ?').bind(Math.floor(Date.now()/1000)).run();
  if (!env.MERCADO_PAGO_ACCESS_TOKEN) return;
  const order = await env.DB.prepare(`SELECT o.id,o.order_number,p.provider_order_id FROM checkout_security s
    JOIN orders o ON o.id=s.order_id JOIN payments p ON p.order_id=o.id
    WHERE datetime(s.expires_at)<datetime('now','-1 hour') AND p.provider='mercado_pago'
      AND o.status IN ('pending_payment','cancelled')
      AND (s.checked_at IS NULL OR s.checked_at<datetime('now','-10 minutes'))
      AND EXISTS(SELECT 1 FROM stock_reservations r WHERE r.order_id=o.id AND r.status='held')
    ORDER BY COALESCE(s.checked_at,'') LIMIT 1`).first<{id:number;order_number:string;provider_order_id:string|null}>();
  if (!order) return;
  await env.DB.prepare('UPDATE checkout_security SET checked_at=CURRENT_TIMESTAMP WHERE order_id=?').bind(order.id).run();
  // Unknown preference creation outcomes retain reservations for manual review.
  if (!order.provider_order_id) return;
  const pref = await mercadoPago<{expires:boolean;expiration_date_to:string}>(env,`/checkout/preferences/${encodeURIComponent(order.provider_order_id)}`);
  if (!pref.expires || !Number.isFinite(Date.parse(pref.expiration_date_to)) || Date.parse(pref.expiration_date_to)>Date.now()-3600000) return;
  const found = await mercadoPago<{results:MercadoPagoPayment[];paging:{total:number}}>(env,
    `/v1/payments/search?external_reference=${encodeURIComponent(order.order_number)}&limit=100`);
  if (!Array.isArray(found.results) || !found.paging || found.paging.total!==found.results.length) return;
  const approved = found.results.filter(p=>p.status==='approved');
  if (approved.length) { for (const payment of approved) await applyMercadoPagoPayment(env,payment); return; }
  if (found.results.some(p=>!['rejected','cancelled'].includes(p.status))) return;
  await releaseCheckout(env,order.id);
}

export async function cleanupStalePendingOrders(env: Env): Promise<number> {
  const rows=await env.DB.prepare(`SELECT id FROM orders WHERE status='pending_payment'
    AND datetime(created_at)<=datetime('now','-48 hours') ORDER BY id LIMIT 25`).all<{id:number}>();
  for(const order of rows.results){
    await env.DB.batch([
      env.DB.prepare("UPDATE stock_reservations SET status='released' WHERE order_id=? AND status='held'").bind(order.id),
      env.DB.prepare("UPDATE gift_card_uses SET status='released' WHERE order_id=? AND status='reserved'").bind(order.id),
      env.DB.prepare('DELETE FROM payments WHERE order_id=?').bind(order.id),
      env.DB.prepare('DELETE FROM checkout_security WHERE order_id=?').bind(order.id),
      env.DB.prepare('DELETE FROM stock_reservations WHERE order_id=?').bind(order.id),
      env.DB.prepare('DELETE FROM gift_card_uses WHERE order_id=?').bind(order.id),
      env.DB.prepare('UPDATE personalization_uploads SET order_id=NULL WHERE order_id=?').bind(order.id),
      env.DB.prepare('DELETE FROM order_items WHERE order_id=?').bind(order.id),
      env.DB.prepare("DELETE FROM orders WHERE id=? AND status='pending_payment'").bind(order.id),
    ]);
  }
  return rows.results.length;
}

export async function mercadoPagoDiagnostic(env: Env): Promise<Response> {
  if (!env.MERCADO_PAGO_ACCESS_TOKEN) return apiError("O Mercado Pago ainda não está configurado.", 503, "PAYMENT_NOT_CONFIGURED");
  try {
    const methods = await mercadoPago<MercadoPagoMethod[]>(env, "/v1/payment_methods");
    const pix = methods.find(method => method.id === "pix" || method.payment_type_id === "bank_transfer");
    return json({ ok: true, pix: { available: Boolean(pix), status: pix?.status || null, id: pix?.id || null }, checkout_pro: true });
  } catch {
    return apiError("Não foi possível consultar os meios de pagamento.", 502, "PAYMENT_PROVIDER_ERROR");
  }
}
