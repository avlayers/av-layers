import { describe, expect, it } from 'vitest';
import { config, type CapVars } from '../src/config.ts';
import wrangler from '../wrangler.json' with { type: 'json' };

const vars = (env: { vars?: Partial<CapVars> }) => ({ ...wrangler.vars, ...env.vars }) as CapVars;

describe('config', () => {
  it('accepts every environment wrangler.json deploys', () => {
    for (const env of [wrangler, wrangler.env.staging, wrangler.env.production]) expect(config(vars(env))).not.toBeNull();
    expect(config(vars(wrangler.env.production))).toMatchObject({ caps: { month: 4_500_000, day: 300_000 } });
  });

  it('refuses caps no call could fit inside, and a missing origin', () => {
    const good = vars(wrangler.env.production);
    expect(config({ ...good, AV_MCP_DAILY_UNITS: '500' })).toBeNull();
    expect(config({ ...good, AV_MCP_MONTHLY_UNITS: '1000' })).toBeNull();
    expect(config({ ...good, AV_MCP_IP_SHARE: 'x' })).toBeNull();
    expect(config({ ...good, AV_APP_ORIGIN: '' })).toBeNull();
  });
});
