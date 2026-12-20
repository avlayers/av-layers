import type { Caps } from './budget.ts';
import { MAX_UPSTREAM_REQUESTS } from './upstream.ts';

/** The Worker's vars that set the spend cap and the app link (`wrangler.json`). */
export interface CapVars {
  readonly AV_APP_ORIGIN: string;
  readonly AV_MCP_MONTHLY_UNITS: string;
  readonly AV_MCP_DAILY_UNITS: string;
  readonly AV_MCP_IP_SHARE: string;
}

/** The caps and app origin, or null when they are unset or no call could ever fit inside them. */
export function config(env: CapVars): { caps: Caps; appOrigin: string } | null {
  const caps = { month: Number(env.AV_MCP_MONTHLY_UNITS), day: Number(env.AV_MCP_DAILY_UNITS), ipShare: Number(env.AV_MCP_IP_SHARE) };
  const fits = Number.isSafeInteger(caps.month) && Number.isSafeInteger(caps.day) && caps.ipShare > 0 && caps.ipShare <= 1 && caps.day * caps.ipShare >= MAX_UPSTREAM_REQUESTS && caps.month >= caps.day;
  return fits && URL.canParse(env.AV_APP_ORIGIN ?? '') && new URL(env.AV_APP_ORIGIN).origin !== 'null' ? { caps, appOrigin: new URL(env.AV_APP_ORIGIN).origin } : null;
}
