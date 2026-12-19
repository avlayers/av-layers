import { DurableObject } from 'cloudflare:workers';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { Ledger, type Caps, type Refusal } from './budget.ts';
import { config, type CapVars } from './config.ts';
import { spendGate } from './gate.ts';
import { admit, CORS, json, MAX_BODY_BYTES, rpcError } from './http.ts';
import { createServer } from './server.ts';
import { upstreamClient } from './upstream.ts';

/** Worker bindings and vars: `wrangler.json`. */
export interface Env extends CapVars {
  readonly API: Fetcher;
  readonly BUDGET: DurableObjectNamespace<Budget>;
  readonly CALL_LIMITER: RateLimit;
  readonly AV_DEPLOYMENT_ID?: string;
}

/** How long ledger counts wait in memory before they are written. */
const FLUSH_MS = 10_000;

/** The one spend ledger per environment. */
export class Budget extends DurableObject {
  private scheduled = false;
  private readonly ledger = new Ledger(this.ctx.storage, () => {
    if (this.scheduled) return;
    this.scheduled = true;
    // A failed schedule lets the next change try again, so counts are never left unflushed.
    this.ctx.waitUntil(this.ctx.storage.setAlarm(Date.now() + FLUSH_MS).catch((error: unknown) => {
      this.scheduled = false;
      console.error('MCP ledger alarm not set', String(error));
    }));
  });
  override async alarm(): Promise<void> {
    this.scheduled = false;
    await this.ledger.flush();
  }
  reserve(caller: string, caps: Caps, units: number, now: number): Promise<{ refused: Refusal } | { epoch: string }> { return this.ledger.reserve(caller, caps, units, now); }
  settle(caller: string, spent: number, held: number, epoch: string, now: number): Promise<void> { return this.ledger.settle(caller, spent, held, epoch, now); }
}

/** The ledger lives in one place; created there rather than beside whoever calls first. Between US and European pilots. */
const LEDGER_LOCATION: DurableObjectLocationHint = 'enam';

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/healthz') return json({ ok: true, deploymentId: env.AV_DEPLOYMENT_ID ?? null });
    if (pathname.replace(/\/+$/, '') !== '/mcp') return json({ error: 'Not found. The MCP endpoint is /mcp' }, 404);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...CORS, 'access-control-max-age': '86400' } });

    const admitted = await admit(request, env.CALL_LIMITER);
    if (admitted instanceof Response) return admitted;
    const { ip, caller, body } = admitted;

    const settings = config(env);
    if (!settings) {
      console.error('MCP caps or app origin are not configured');
      return rpcError(503, 'The forecast tools are not configured. Try again later');
    }
    const { caps, appOrigin } = settings, ledger = env.BUDGET.get(env.BUDGET.idFromName('ledger'), { locationHint: LEDGER_LOCATION });
    const spend = spendGate({ ledger, caps, caller, appOrigin, waitUntil: promise => ctx.waitUntil(promise) });
    const handler = createMcpHandler(() => createServer({
      appOrigin,
      now: Date.now,
      gate: work => spend(meter => work(upstreamClient(env.API, ip, meter)))
    }), { responseMode: 'json', maxSubscriptions: 0, keepAliveMs: 0, maxRequestBodySize: MAX_BODY_BYTES,
      // The SDK warns on every request that json mode drops mid-call notifications (none are sent); its errors are logged.
      logger: { warn: () => {}, debug: () => {} }, onerror: error => console.error('MCP handler', String(error)) });
    const response = await handler.fetch(request, body === undefined ? {} : { parsedBody: body });
    for (const [name, value] of Object.entries(CORS)) response.headers.set(name, value);
    return response;
  }
} satisfies ExportedHandler<Env>;
