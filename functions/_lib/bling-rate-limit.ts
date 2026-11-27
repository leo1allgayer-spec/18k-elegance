import type { Env } from './types';
export class BlingThrottleError extends Error {
 readonly status=429;
 constructor(readonly retryAfterSeconds:number){super('Bling HTTP 429: aguarde o intervalo seguro entre requisições.');}
}
// Atomic shared reservations pace concurrent webhook, admin and stock workers.
// Two requests/second leaves room below Bling's account-wide 3/second limit.
export async function waitForBlingSlot(env:Pick<Env,'DB'>){
 const now=Date.now();
 const row=await env.DB.prepare(`INSERT INTO bling_api_rate_limit(id,next_at,cooldown_until) VALUES(1,?,0)
  ON CONFLICT(id) DO UPDATE SET next_at=MAX(bling_api_rate_limit.next_at,excluded.next_at-500)+500
  RETURNING next_at,cooldown_until`).bind(now+500).first<{next_at:number;cooldown_until:number}>();
 if(!row)throw new Error('Não foi possível reservar uma chamada ao Bling.');
 if(row.cooldown_until>now)throw new BlingThrottleError(Math.ceil((row.cooldown_until-now)/1000));
 const delay=row.next_at-500-now;
 if(delay>5000)throw new BlingThrottleError(Math.ceil(delay/1000));
 if(delay>0)await new Promise(resolve=>setTimeout(resolve,delay));
}
export async function blingCooldown(env:Pick<Env,'DB'>,response:Response,period?:string){
 const header=response.headers.get('Retry-After');
 const seconds=header && /^\d+$/.test(header)?Number(header):header?Math.ceil((Date.parse(header)-Date.now())/1000):0;
 const retry=Math.max(period==='day'?86400:60,Number.isFinite(seconds)?seconds:0);
 await env.DB.prepare('UPDATE bling_api_rate_limit SET cooldown_until=MAX(cooldown_until,?) WHERE id=1').bind(Date.now()+retry*1000).run();
 return retry;
}
