import type { Env } from "./types";

export function normalizeBrazilPhone(value: string): string | null {
  let digits = value.replace(/\D/g, "");
  if (digits.startsWith("0")) digits = digits.slice(1);
  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
  return /^55\d{10,11}$/.test(digits) ? digits : null;
}

export function whatsappConfigured(env: Env): boolean {
  return Boolean(env.EVOLUTION_API_URL && env.EVOLUTION_API_KEY && env.EVOLUTION_INSTANCE);
}

/** Read-only provider check. Never return provider bodies, API keys or phone numbers. */
export async function whatsappConnectionStatus(env: Env) {
  if (!whatsappConfigured(env)) return { configured: false, connected: false, state: 'not_configured' };
  const base = env.EVOLUTION_API_URL!.trim().replace(/\/+$/, '');
  if (!/^https:\/\//i.test(base)) return { configured: true, connected: false, state: 'invalid_url' };
  try {
    const response = await fetch(`${base}/instance/connectionState/${encodeURIComponent(env.EVOLUTION_INSTANCE!.trim())}`, {
      headers: { apikey: env.EVOLUTION_API_KEY!.trim(), Accept: 'application/json' },
      redirect: 'manual', signal: AbortSignal.timeout(10000),
    });
    const payload = response.ok ? await response.json<{ instance?: { state?: string } }>().catch(() => ({} as { instance?: { state?: string } })) : {};
    const state = ['open', 'close', 'connecting'].includes(payload.instance?.state || '') ? payload.instance!.state! : 'provider_error';
    return { configured: true, connected: response.ok && state === 'open', state, http_status: response.status, provider_origin: new URL(base).origin };
  } catch {
    return { configured: true, connected: false, state: 'unreachable' };
  }
}

export async function sendWhatsAppMessage(env: Env, to: string, text: string): Promise<void> {
  if (!env.EVOLUTION_API_URL || !env.EVOLUTION_API_KEY || !env.EVOLUTION_INSTANCE) throw new Error("EVOLUTION_NOT_CONFIGURED");
  const baseUrl = env.EVOLUTION_API_URL.trim().replace(/\/+$/, "");
  const apiKey = env.EVOLUTION_API_KEY.trim();
  const instance = env.EVOLUTION_INSTANCE.trim();
  if (!/^https:\/\//i.test(baseUrl)) throw new Error("EVOLUTION_URL_INVALID");
  const response = await fetch(`${baseUrl}/message/sendText/${encodeURIComponent(instance)}`, {
    method: "POST",
    headers: { apikey: apiKey, "Content-Type": "application/json" },
    // Some Evolution installations fail the entire request while generating a
    // remote link preview. The URL remains clickable in WhatsApp without it.
    body: JSON.stringify({ number: to, text, delay: 800, linkPreview: false }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    console.error("Evolution API error", { status: response.status });
    throw new Error(`EVOLUTION_SEND_FAILED_${response.status}`);
  }
}

export async function sendWhatsAppImage(env: Env, to: string, imageUrl: string, caption: string, fileName='cartao-presente-elegance-18k.png'): Promise<void> {
  if(!/^https:\/\//i.test(imageUrl))throw new Error('EVOLUTION_URL_INVALID');
  return sendImageMedia(env,to,imageUrl,caption,fileName);
}
export async function sendWhatsAppPng(env:Env,to:string,png:Uint8Array,caption:string):Promise<void>{
  if(png[0]!==137||png[1]!==80||png[2]!==78||png[3]!==71)throw new Error('INVALID_PNG');
  let data='';for(let i=0;i<png.length;i+=8192)data+=String.fromCharCode(...png.subarray(i,i+8192));
  return sendImageMedia(env,to,btoa(data),caption,'cartao-presente-elegance-18k.png');
}
async function sendImageMedia(env:Env,to:string,imageUrl:string,caption:string,fileName:string):Promise<void>{
  if (!env.EVOLUTION_API_URL || !env.EVOLUTION_API_KEY || !env.EVOLUTION_INSTANCE) throw new Error("EVOLUTION_NOT_CONFIGURED");
  const baseUrl = env.EVOLUTION_API_URL.trim().replace(/\/+$/, "");
  const apiKey = env.EVOLUTION_API_KEY.trim();
  const instance = env.EVOLUTION_INSTANCE.trim();
  if (!/^https:\/\//i.test(baseUrl)) throw new Error("EVOLUTION_URL_INVALID");
  const response = await fetch(`${baseUrl}/message/sendMedia/${encodeURIComponent(instance)}`, {
    method: "POST",
    headers: { apikey: apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      number: to,
      mediatype: "image",
      mimetype: "image/png",
      media: imageUrl,
      fileName,
      caption,
      delay: 800,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    console.error("Evolution media error", { status: response.status });
    throw new Error(`EVOLUTION_MEDIA_FAILED_${response.status}`);
  }
}
