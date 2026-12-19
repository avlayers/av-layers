import { DurableObject } from 'cloudflare:workers';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { Ledger, REFUSAL_TEXT, type Caps, type Refusal } from './budget.ts';
import { createServer } from './server.ts';
import { upstreamClient } from './upstream.ts';
import type { ApiClient } from '@av/client';

/** Worker bindings and vars: `wrangler.json`. */
export interface Env {
  readonly API: Fetcher;
  readonly BUDGET: DurableObjectNamespace<Budget>;
  readonly CALL_LIMITER: RateLimit;
  readonly AV_APP_ORIGIN: string;
  readonly AV_MCP_MONTHLY_UNITS: string;
  readonly AV_MCP_DAILY_UNITS: string;
  readonly AV_MCP_IP_SHARE: string;
  readonly AV_DEPLOYMENT_ID?: string;
}

/** The one spend ledger per environment. */
export class Budget extends DurableObject {
  private readonly ledger = new Ledger(this.ctx.storage);
  check(caller: string, caps: Caps, now: number): Promise<Refusal | null> { return this.ledger.check(caller, caps, now); }
  settle(caller: string, units: number, now: number): Promise<void> { return this.ledger.settle(caller, units, now); }
}

/** A month or day refusal seen by this isolate: later calls skip the ledger until it lapses. */
let refusedUntil = 0, refusedWith: Refusal = 'day';
const RECHECK_MS = 60_000;

function config(env: Env): { caps: Caps; appOrigin: string } {
  const caps = { month: Number(env.AV_MCP_MONTHLY_UNITS), day: Number(env.AV_MCP_DAILY_UNITS), ipShare: Number(env.AV_MCP_IP_SHARE) };
  if (!(caps.month > 0 && caps.day > 0 && caps.ipShare > 0 && caps.ipShare <= 1) || !URL.canParse(env.AV_APP_ORIGIN)) throw new Error('MCP caps or app origin are not configured');
  return { caps, appOrigin: env.AV_APP_ORIGIN };
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/healthz') return json({ ok: true, deploymentId: env.AV_DEPLOYMENT_ID ?? null });
    if (pathname !== '/mcp') return json({ error: 'Not found. The MCP endpoint is /mcp' }, 404);

    const caller = request.headers.get('cf-connecting-ip') ?? 'local';
    if (request.method === 'POST' && !(await env.CALL_LIMITER.limit({ key: caller })).success) return json({ error: 'Too many requests' }, 429);

    const { caps: limits, appOrigin } = config(env), ledger = env.BUDGET.get(env.BUDGET.idFromName('ledger'));
    const gate = async <T>(work: (api: ApiClient) => Promise<T>) => {
      const now = Date.now();
      const refusal = now < refusedUntil ? refusedWith : await ledger.check(caller, limits, now);
      if (refusal) {
        if (refusal !== 'caller') [refusedUntil, refusedWith] = [now + RECHECK_MS, refusal];
        return { refused: REFUSAL_TEXT[refusal] };
      }
      const meter = { units: 0 };
      try {
        return { value: await work(upstreamClient(env.API, caller, meter)) };
      } finally {
        if (meter.units) ctx.waitUntil(ledger.settle(caller, meter.units, Date.now()));
      }
    };
    const handler = createMcpHandler(() => createServer({
      appOrigin,
      now: Date.now,
      gate
    }), { responseMode: 'json', maxSubscriptions: 0, keepAliveMs: 0, maxRequestBodySize: 65_536 });
    return handler.fetch(request);
  }
} satisfies ExportedHandler<Env>;
