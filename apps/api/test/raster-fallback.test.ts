import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { manifestV5Schema } from '@av/contracts';
import { NOW, createV5Fixture } from './v5-fixture';

const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

function coarseFixture() {
  const fixture = createV5Fixture({ maxZoom: 2 });
  fixture.manifest = manifestV5Schema.parse({ ...fixture.manifest, mapData: { sha256: 'd'.repeat(64), bytes: 100 },
    artifacts: fixture.manifest.artifacts.map(artifact => ({ ...artifact, maxZoom: 1 })) });
  fixture.objects.set(`builds/gfs/${fixture.buildId}/manifest.json`, json(fixture.manifest));
  return fixture;
}

describe('coarse raster fallback', () => {
  it('advertises that tiles follow artifact maxZoom on /healthz', async () => {
    const response = await createV5Fixture().request('/healthz');
    expect(await response.json()).toMatchObject({ ok: true, capabilities: ['artifact-max-zoom', 'convergence-v2', 'convergence-v3', 'convergence-v4', 'layer-bl-w'] });
  });

  it('advertises and serves fine raster tiles only to the published raster zoom', async () => {
    const fixture = coarseFixture();
    const tilejson = await fixture.request(`/v1/models/gfs/runs/${fixture.buildId}/layers/usable-lift-agl/h001/tilejson.json`);
    expect(tilejson.status).toBe(200);
    expect(await tilejson.json()).toMatchObject({ maxzoom: 1 });
    const above = await fixture.request(`/tiles/gfs/${fixture.buildId}/usable-lift-agl/h001/2/0/0.webp`);
    expect(above.status).toBe(400);
    expect(await above.json()).toMatchObject({ title: 'invalid-tile' });
    expect(fixture.get.mock.calls.some(([key]) => key.endsWith('.pmtiles'))).toBe(false);
  });

  it('keeps the coverage zoom for builds without a raster zoom', async () => {
    const fixture = createV5Fixture({ maxZoom: 2 });
    const tilejson = await fixture.request(`/v1/models/gfs/runs/${fixture.buildId}/layers/usable-lift-agl/h001/tilejson.json`);
    expect(await tilejson.json()).toMatchObject({ maxzoom: 2 });
  });

  it('logs well-formed fallback reports and rejects anything else', async () => {
    const fixture = createV5Fixture(), log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const ok = await fixture.request('/v1/events/lift-fallback?model=gfs&layer=usable-lift-agl&scope=frame&raster=coarse');
    expect(ok.status).toBe(204);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(ok.headers.get('access-control-allow-origin')).toBe('*');
    expect(log.mock.calls.map(([line]) => JSON.parse(String(line))).filter(line => line.event === 'lift-raster-fallback'))
      .toEqual([{ event: 'lift-raster-fallback', model: 'gfs', layer: 'usable-lift-agl', scope: 'frame', raster: 'coarse' }]);
    expect((await fixture.request('/v1/events/lift-fallback?model=gfs&layer=usable-lift-msl&scope=device&raster=coarse')).status).toBe(204);
    for (const query of ['model=nope&layer=usable-lift-agl&scope=frame&raster=coarse', 'model=gfs&layer=nope&scope=frame&raster=coarse',
      'model=gfs&layer=usable-lift-agl&scope=all&raster=coarse', 'model=gfs&layer=usable-lift-agl&scope=frame&raster=fine',
      'model=gfs&layer=usable-lift-agl&scope=frame&raster=coarse&extra=1', 'model=gfs&model=gfs&layer=usable-lift-agl&scope=frame&raster=coarse']) {
      expect((await fixture.request(`/v1/events/lift-fallback?${query}`)).status).toBe(400);
    }
  });
});
