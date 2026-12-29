import type { Env } from "../../_lib/types";
import { apiError, json, readJson } from "../../_lib/http";
import { sendScheduledGiftCards } from "../../_lib/gift-cards";
import { sendPendingLoyaltyNotifications } from '../../_lib/loyalty-notifications';
import { sendPendingStoreNotifications } from '../../_lib/store-notifications';
import { verifyStockTick } from "../../_lib/stock-signature";
import { whatsappConnectionStatus, sendWhatsAppMessage, sendWhatsAppImage, sendWhatsAppPng, normalizeBrazilPhone } from '../../_lib/whatsapp';
import { consumeLimit } from '../../_lib/request-security';
import { sha256 } from '../../_lib/auth';

export const onRequest: PagesFunction<Env> = async ({ request, env }) => {
  if (request.method !== "POST") return apiError("Método não permitido.", 405);
  const timestamp = request.headers.get("X-Stock-Time") || "";
  const signature = request.headers.get("X-Stock-Signature") || "";
  const control = await env.DB.prepare("SELECT secret FROM bling_stock_control WHERE id=1").first<{ secret: string }>();
  if (!control || !await verifyStockTick(control.secret, timestamp, signature)) return apiError("Acesso restrito.", 403);
  // Same private scheduler authentication, but no sends or database writes.
  if (new URL(request.url).searchParams.get('diagnostic') === 'whatsapp') {
    return json({ ok: true, whatsapp: await whatsappConnectionStatus(env) });
  }
  // Explicit maintenance test: fictitious fixed content, never customer queues.
  // Claim the limit before sending; an uncertain outcome must not be repeated.
  if (new URL(request.url).searchParams.get('diagnostic') === 'whatsapp-test') {
    const kind = new URL(request.url).searchParams.get('kind');
    if (!kind || !['text', 'loyalty', 'gift'].includes(kind)) return apiError('Teste inválido.', 400);
    let to = '5551994927676';
    if (request.headers.get('Content-Type')?.includes('application/json')) {
      let body: { phone?: unknown };
      try { body = await readJson(request); } catch { return apiError('Dados do teste inválidos.', 400); }
      const normalized = typeof body.phone === 'string' && body.phone.length <= 30 ? normalizeBrazilPhone(body.phone) : null;
      if (!normalized) return apiError('Telefone de teste inválido.', 400);
      to = normalized;
    }
    // One explicitly authorized external recipient, valid for this maintenance
    // window only. Do not turn this into an arbitrary-recipient sending API.
    if (to !== '5551994927676' && (Date.now() > 1798512903795 || await sha256(to) !== '39c9d52160fafce19ae2f2846e03b7e94398aca19c6bb93348f6c94824fd976c')) return apiError('Destinatário de teste não autorizado ou autorização expirada.', 403);
    // Numbers are passed privately, never embedded in source or response/logs.
    if (!await consumeLimit(env, 'whatsapp-maintenance-test:total', 9, 3600)) return apiError('Limite de testes atingido.', 429);
    const key = to === '5551994927676' ? `whatsapp-maintenance-test:${kind}` : `whatsapp-maintenance-test:${kind}:${to}`;
    if (!await consumeLimit(env, key, 1, 3600)) return apiError('Teste já executado nesta hora. Confira o recebimento antes de repetir.', 429);
    try {
      if (kind === 'text') await sendWhatsAppMessage(env, to, 'TESTE TÉCNICO — Elegance 18K\nValidação do envio de texto usado na recuperação de senha. Nenhuma senha foi alterada e nenhum link de acesso foi gerado.');
      if (kind === 'loyalty') await sendWhatsAppImage(env, to, 'https://elegance18k.com/assets/loyalty-card-1.png', 'TESTE TÉCNICO — envio da imagem de fidelidade. Não altera pontos ou pedidos.', 'teste-fidelidade.png');
      if (kind === 'gift') {
        const { renderGiftCard } = await import('../../_lib/gift-card-image');
        const png = await renderGiftCard({ recipient_name: 'TESTE — SEM VALOR', sender_name: 'Elegance 18K', initial_cents: 0, message: 'Validação técnica. Não é um cartão válido.' });
        await sendWhatsAppPng(env, to, png, 'TESTE TÉCNICO — imagem do cartão-presente. Sem saldo, sem código válido e sem compra.');
      }
      return json({ ok: true, test: kind, provider_accepted: true });
    } catch (error) {
      const detail = error instanceof Error && /^EVOLUTION_(?:SEND|MEDIA)_FAILED_\d{3}$/.test(error.message) ? error.message : 'Resultado incerto; conferir recebimento antes de repetir.';
      return json({ ok: false, test: kind, error: detail }, 502);
    }
  }
  // Signed diagnostic renders only fictitious data, without delivery or DB writes.
  if(new URL(request.url).searchParams.get('preview_image')==='1'){
    const {renderGiftCard}=await import('../../_lib/gift-card-image');
    const png=await renderGiftCard({recipient_name:'Exemplo',initial_cents:5000,message:'Parabéns pelo seu dia!'});
    return json({ok:true,image_bytes:png.length});
  }
  await sendPendingLoyaltyNotifications(env);
  await sendPendingStoreNotifications(env);
  return json({ ok: true, ...await sendScheduledGiftCards(env) });
};
