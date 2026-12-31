import { expect, it, vi } from 'vitest';
import { DEFAULT_PRODUCT, PRODUCTS, getProduct, mapFrameCount } from '@av/contracts/models';
import { type ProductDefinition, type ManifestV5 } from '@av/contracts';
import { fixtureManifestV5 } from '~tests/forecast-fixture.js';
import { assertUsefulHorizon } from '../apps/batch/src/publication.js';
import { monitor, monitorMcp, summarizeHealth } from './monitor-health.js';
import * as serving from './smoke-api.js';

const HOUR = 3600000;
function fixture(product: ProductDefinition = DEFAULT_PRODUCT, cycle = '2026-12-21T00:00:00Z', hours = product.frameHours) {
  const manifest = fixtureManifestV5({ layers: ['usable-lift-msl'] });
  manifest.model = product.modelId; manifest.cycle = cycle;
  manifest.createdAt = new Date(Date.parse(cycle) + 1000).toISOString();
  manifest.expiresAt = new Date(Date.parse(cycle) + 7 * 86400000).toISOString();
  manifest.frames = hours.map(hour => ({
    id: `f${String(hour).padStart(3, '0')}`, validTime: new Date(Date.parse(cycle) + hour * HOUR).toISOString(),
    intervalStart: new Date(Date.parse(cycle) + (hour - product.intervalHours) * HOUR).toISOString(),
    intervalEnd: new Date(Date.parse(cycle) + hour * HOUR).toISOString()
  }));
  return manifest;
}
type ProbeOptions = Parameters<typeof serving.probeApi>[0];
/** Monitors `manifest` at `now`; `during` reports more observations after the manifest and may throw. */
function observe(
  manifest: ManifestV5,
  now: number,
  during?: (options: ProbeOptions) => void,
  options?: { fetchImpl?: typeof fetch; environment?: 'staging' | 'production' }
) {
  vi.spyOn(Date, 'now').mockReturnValue(now);
  vi.spyOn(serving, 'probeApi').mockImplementation(async probe => { probe.observeManifest?.(manifest); during?.(probe); return manifest; });
  return monitor('https://api.example', manifest.model, undefined, {
    fetchImpl: options?.fetchImpl ?? (async () => new Response(null, { status: 200 })),
    environment: options?.environment
  });
}
const text = (result: { findings: string[] }) => result.findings.join(';');

it('keeps identity and expiry findings when a later serving probe fails', async () => {
  const manifest = fixture(); manifest.expiresAt = new Date(0).toISOString();
  const result = await observe(manifest, Date.parse(manifest.cycle), options => {
    options.observeClient?.({ route: 'sample', attempts: 2, elapsedMs: 250, outcome: 'failure' });
    throw new Error('sample unavailable');
  });
  expect(result).toMatchObject({ healthy: false, model: DEFAULT_PRODUCT.modelId, buildId: manifest.buildId, sourceRevision: manifest.recipe.sourceRevision });
  for (const finding of ['expired-publication', 'sample unavailable']) expect(text(result)).toContain(finding);
  expect(result.clientRequests.sample).toEqual({ count: 1, retries: 1, failed: 1, maxElapsedMs: 250 });
});

it('reports the first successful response when a probe retries', async () => {
  const manifest = fixture();
  const result = await observe(manifest, Date.parse(manifest.cycle), options => {
    for (const reading of [{ status: 503, elapsedMs: 20 }, { status: 200, elapsedMs: 8, responseCache: 'hit' as const }, { status: 200, elapsedMs: 11 }]) {
      options.observeProbe?.('latest', reading);
    }
  });
  expect(result.healthy).toBe(true);
  expect(result.probes.latest).toMatchObject({ status: 200, elapsedMs: 8, responseCache: 'hit' });
});

it.each(PRODUCTS)('uses monitoring age, horizon and expiry for $modelId', async product => {
  const manifest = fixture(product), cycle = Date.parse(manifest.cycle), last = product.frameHours.at(-1)!;
  const span = Math.min(product.monitoring.maxCycleAgeHours, last - product.monitoring.minHorizonHours);
  const deadline = cycle + span * HOUR - (span >= last ? 1 : 0);
  expect((await observe(manifest, deadline)).healthy).toBe(true);
  const staleAt = cycle + (product.monitoring.maxCycleAgeHours + product.frameHours.at(-1)! + 1) * HOUR;
  const stale = await observe(manifest, staleAt);
  for (const finding of ['upstream-lag', 'shrinking-horizon', 'exhausted-horizon']) expect(text(stale)).toContain(finding);
  expect(stale.findings.some(finding => finding.startsWith('expired-publication'))).toBe(staleAt >= Date.parse(manifest.expiresAt));
});

it.each(PRODUCTS.filter(product => product.capabilities.daylightFrames === 'regional-daylight'))('keeps $modelId daylight-filtered horizons aligned with health', async product => {
  const cycle = '2026-12-21T00:00:00Z';
  const shortened = product.frameHours.filter((_, index) => index % 2 === 0);
  for (const hours of [product.frameHours, shortened]) {
    const manifest = fixture(product, cycle, hours);
    const deadline = Math.min(
      Date.parse(cycle) + Math.min(product.freshness.maxCycleAgeHours, product.frameHours.at(-1)! - product.freshness.minHorizonHours) * HOUR,
      Date.parse(manifest.frames.at(-1)!.validTime) - 1
    );
    expect(() => assertUsefulHorizon(manifest, deadline)).not.toThrow();
    expect((await observe(manifest, deadline)).findings).toEqual([]);
    expect(() => assertUsefulHorizon(manifest, deadline + 1)).toThrow('useful forecast horizon');
    expect((await observe(manifest, deadline + 1)).healthy).toBe(false);
  }
});

it('keeps a delivered Virginia cycle healthy until 30 h age, then flags lag, shrinking and exhausted horizon', async () => {
  const manifest = fixture(getProduct('wrf-va-1km')!, '2026-11-17T12:00:00.000Z');
  expect((await observe(manifest, Date.parse('2026-11-17T18:01:00.000Z'))).healthy).toBe(true);
  expect((await observe(manifest, Date.parse('2026-11-18T18:00:00.000Z'))).findings).toEqual([]);
  const stale = await observe(manifest, Date.parse('2026-11-18T18:01:00.000Z'));
  expect(stale.healthy).toBe(false);
  expect(text(stale)).toContain('upstream-lag');
  expect(text(stale)).not.toContain('shrinking-horizon');
  expect(text(await observe(manifest, Date.parse('2026-11-20T06:01:00.000Z')))).toContain('shrinking-horizon');
  const exhausted = await observe(manifest, Date.parse('2026-11-20T12:00:00.000Z'));
  expect(exhausted.healthy).toBe(false);
  expect(text(exhausted)).toContain('exhausted-horizon');
});

it.each(['No publication for wrf-va-1km', 'corrupt publication'])('fails health when the publication probe reports %s', async defect => {
  vi.spyOn(serving, 'probeApi').mockRejectedValue(new Error(defect));
  const result = await monitor('https://api.example', 'wrf-va-1km');
  expect(result.healthy).toBe(false);
  for (const finding of ['serving-integrity', defect]) expect(text(result)).toContain(finding);
});

it('fails an expired Virginia publication inside its monitoring age', async () => {
  const manifest = fixture(getProduct('wrf-va-1km')!, '2026-11-17T12:00:00.000Z');
  manifest.expiresAt = '2026-11-17T13:00:00.000Z';
  const result = await observe(manifest, Date.parse('2026-11-17T14:00:00.000Z'));
  expect(result.healthy).toBe(false);
  expect(text(result)).toContain('expired-publication');
  expect(result.findings.some(finding => finding.startsWith('upstream-lag'))).toBe(false);
});

it('fails health on a layer that has no data, naming the layer and its frame count', async () => {
  const manifest = fixture();
  manifest.metrics = { emptyLayers: { 'precip-rate': { empty: 72, frames: 72 }, 'visibility': { empty: 1, frames: 72 } } };
  const result = await observe(manifest, Date.parse(manifest.cycle));
  expect(result.healthy).toBe(false);
  expect(result.findings).toEqual(['empty-layer: precip-rate has no data in 72 of 72 frames', 'empty-layer: visibility has no data in 1 of 72 frames']);
  expect(summarizeHealth([result])).toEqual({ servingFailed: true, staleModels: [] });
  manifest.metrics = { emptyLayers: { 'precip-rate': 72 } };
  expect((await observe(manifest, Date.parse(manifest.cycle))).findings).toEqual(['empty-layer: unreadable empty-layer counts in the manifest']);
});

it('reports an unknown model before probing', async () => {
  const probe = vi.spyOn(serving, 'probeApi');
  expect(text(await monitor('https://api.example', 'unknown'))).toContain('Unknown forecast model');
  expect(probe).not.toHaveBeenCalled();
});

it('finds an exhausted map prefix even when later native samples remain', async () => {
  const retained = fixture(DEFAULT_PRODUCT, '2026-11-06T00:00:00Z', [1, 24, 72, 384]);
  const manifest = { ...retained, mapFrameCount: 2 };
  expect(text(await observe(manifest, Date.parse(manifest.cycle) + 25 * HOUR))).toContain('exhausted-horizon');
});

it('reports a model that runs out of time as a timeout', async () => {
  vi.spyOn(serving, 'probeApi').mockImplementation(async ({ signal }) => { signal?.throwIfAborted(); throw new Error('unreachable'); });
  const result = await monitor('https://api.example', DEFAULT_PRODUCT.modelId, AbortSignal.abort(new DOMException('', 'TimeoutError')));
  expect(result).toMatchObject({ healthy: false, findings: ['timeout: no result in 5 min'] });
});

it('warns without failing when a build drops the configured outlook frames', async () => {
  const product = getProduct('gfs')!, map = product.frameHours.filter(hour => hour <= product.mapEndHour!);
  expect(map.length).toBeLessThan(product.frameHours.length);
  const full = { ...fixture(product), mapFrameCount: map.length }, cut = { ...fixture(product, undefined, map), mapFrameCount: map.length };
  const now = Date.parse(full.cycle) + HOUR;
  expect(await observe(full, now)).toMatchObject({ healthy: true, warnings: [] });
  const missing = await observe(cut, now);
  expect(missing).toMatchObject({ healthy: true, findings: [] });
  expect(missing.warnings).toEqual(['outlook-missing: the latest build publishes no frames after the map prefix']);
  expect((await observe({ ...cut, mapFrameCount: undefined }, now)).warnings).toHaveLength(1);
  // A model without a configured outlook never warns.
  const regional = getProduct('icon-eu')!;
  expect(regional.frameHours.length).toBe(mapFrameCount(regional));
  expect((await observe({ ...fixture(regional), mapFrameCount: regional.frameHours.length }, now)).warnings).toEqual([]);
});

it('monitors MCP via /healthz and point, reporting a spent allowance as a finding', async () => {
  const stub = (point: object): typeof fetch => async input => {
    if (String(input).endsWith('/healthz')) return Response.json({ ok: true, deploymentId: 'rev' });
    return Response.json({ jsonrpc: '2.0', id: 1, result: point });
  };
  expect(await monitorMcp('https://mcp.example', undefined, { fetchImpl: stub({ content: [{ type: 'text', text: '{}' }] }), retries: 0 }))
    .toMatchObject({ healthy: true, model: 'mcp', findings: [] });
  const spent = await monitorMcp('https://mcp.example', undefined, {
    fetchImpl: stub({ isError: true, content: [{ type: 'text', text: "Today's free AV Layers assistant allowance is used up. It resets at 00:00 UTC" }] }),
    retries: 0
  });
  expect(spent).toMatchObject({ healthy: false, model: 'mcp' });
  expect(text(spent)).toContain('allowance-spent:');
  const timedOut = await monitorMcp('https://mcp.example', AbortSignal.abort(new DOMException('', 'TimeoutError')), {
    fetchImpl: async (_input, init) => { init?.signal?.throwIfAborted(); return Response.json({ ok: true, deploymentId: null }); },
    retries: 0
  });
  expect(timedOut).toMatchObject({ healthy: false, findings: ['timeout: no result in 5 min'] });
});

it('separates stale-model findings from serving failures', () => {
  expect(summarizeHealth([
    { model: 'gfs', findings: [] },
    { model: 'mcp', findings: [] }
  ])).toEqual({ servingFailed: false, staleModels: [] });

  expect(summarizeHealth([
    { model: 'icon-eu', findings: ['upstream-lag: source cycle exceeds the admitted age'] },
    { model: 'gfs', findings: ['expired-publication: retained build expired'] },
    { model: 'mcp', findings: [] }
  ])).toEqual({ servingFailed: false, staleModels: ['gfs', 'icon-eu'] });

  expect(summarizeHealth([
    { model: 'gfs', findings: ['serving-integrity: 503'] },
    { model: 'mcp', findings: [] }
  ])).toEqual({ servingFailed: true, staleModels: [] });

  expect(summarizeHealth([
    { model: 'gfs', findings: ['upstream-lag: late', 'serving-integrity: corrupt'] },
    { model: 'mcp', findings: ['allowance-spent: empty'] }
  ])).toEqual({ servingFailed: true, staleModels: ['gfs'] });
});

it('warns on missing launch, XC or series files once a build is more than 2 h old', async () => {
  const manifest = fixture(getProduct('icon-eu')!);
  const created = Date.parse(manifest.createdAt);
  const problem = (title: string) => Response.json({ type: `urn:windy-av:${title}`, title, status: 404 }, { status: 404 });

  // A 30 min old build skips post-publish probes and yields no warnings.
  const youngFetch = vi.fn<typeof fetch>(async () => problem('xc-not-ready'));
  const young = await observe(manifest, created + 30 * 60_000, undefined, { fetchImpl: youngFetch });
  expect(young).toMatchObject({ healthy: true, findings: [], warnings: [] });
  expect(youngFetch).not.toHaveBeenCalled();

  // A 3 h old build answering xc-not-ready yields one warning naming model, build and forecast-series.yml.
  const seen: string[] = [];
  const xcMissing = await observe(manifest, created + 3 * HOUR, undefined, {
    fetchImpl: async input => {
      const path = new URL(String(input)).pathname;
      seen.push(path);
      if (path.endsWith('/xc/0/0/0')) return problem('xc-not-ready');
      if (path.endsWith('/launches/8/0/0')) return problem('no-launches');
      return Response.json({ frames: [], kinds: [] });
    }
  });
  expect(seen).toHaveLength(3);
  expect(xcMissing).toMatchObject({ healthy: true, findings: [] });
  expect(xcMissing.warnings).toHaveLength(1);
  for (const token of [manifest.model, manifest.buildId, 'forecast-series.yml']) {
    expect(xcMissing.warnings[0]).toContain(token);
  }

  // no-xc and no-launches mean the files exist and yield no warnings.
  const present = await observe(manifest, created + 3 * HOUR, undefined, {
    fetchImpl: async input => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/xc/0/0/0')) return problem('no-xc');
      if (path.endsWith('/launches/8/0/0')) return problem('no-launches');
      return Response.json({ frames: [], kinds: [] });
    }
  });
  expect(present).toMatchObject({ healthy: true, findings: [], warnings: [] });

  // All three missing yield three warnings, naming the configured environment.
  const allMissing = await observe(manifest, created + 3 * HOUR, undefined, {
    environment: 'staging',
    fetchImpl: async input => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/xc/0/0/0')) return problem('xc-not-ready');
      if (path.endsWith('/launches/8/0/0')) return problem('launches-not-ready');
      return problem('unknown-resource');
    }
  });
  expect(allMissing).toMatchObject({ healthy: true, findings: [] });
  expect(allMissing.warnings).toHaveLength(3);
  for (const warning of allMissing.warnings) {
    for (const token of [manifest.model, manifest.buildId, 'forecast-series.yml', '-f environment=staging']) {
      expect(warning).toContain(token);
    }
  }

  // Transient network errors on optional probes warn-only and do not fail health.
  const transient = await observe(manifest, created + 3 * HOUR, undefined, {
    fetchImpl: async () => { throw new Error('network down'); }
  });
  expect(transient).toMatchObject({ healthy: true, findings: [], warnings: [] });
});

it.each([
  ['one failed request', [{ route: 'sample', attempts: 1, elapsedMs: 300, outcome: 'failure' }], 'failed-request: sample failed 1 of 1 requests'],
  ['three repeated requests', [{ route: 'latest', attempts: 2, elapsedMs: 400, outcome: 'success' }, { route: 'latest', attempts: 2, elapsedMs: 400, outcome: 'success' },
    { route: 'sample', attempts: 2, elapsedMs: 300, outcome: 'success' }], 'repeated-requests: 3 in one check (latest 2, sample 1)'],
  ['a repeated 6 s sample answer', [{ route: 'sample', attempts: 2, elapsedMs: 6_000, outcome: 'success' }], 'slow-answer: sample took 6.0 s, limit 5 s (1 repeated)'],
  ['a 16 s profile answer', [{ route: 'profile', attempts: 1, elapsedMs: 16_000, outcome: 'success' }], 'slow-answer: profile took 16.0 s, limit 15 s']
] as const)('turns %s inside a check that got its answers into one finding', async (_name, metrics, finding) => {
  const result = await observe(fixture(), Date.parse(fixture().cycle), options => { for (const metric of metrics) options.observeClient?.(metric); });
  expect(result).toMatchObject({ healthy: false, findings: [finding] });
});

it('keeps the normal request values green', async () => {
  // The slowest answers of 40 green runs (December 2026) and the two repeats a check may make.
  const worst = { catalog: 2_200, latest: 800, sample: 2_400, samples: 1_900, profile: 6_400 } as const;
  const result = await observe(fixture(), Date.parse(fixture().cycle), options => {
    for (const [route, elapsedMs] of Object.entries(worst)) options.observeClient?.({ route: route as keyof typeof worst, attempts: route === 'sample' || route === 'latest' ? 2 : 1, elapsedMs, outcome: 'success' });
    options.observeClient?.({ route: 'profile', attempts: 1, elapsedMs: 15_000, outcome: 'success' });
  });
  expect(result).toMatchObject({ healthy: true, findings: [] });
});

it('reports a failed probe once, not again through its requests', async () => {
  const result = await observe(fixture(), Date.parse(fixture().cycle), options => {
    options.observeClient?.({ route: 'latest', attempts: 3, elapsedMs: 20_000, outcome: 'failure' });
    throw new Error('latest unavailable');
  });
  expect(result.findings).toEqual([expect.stringMatching(/^serving-integrity: .*latest unavailable/)]);
});
