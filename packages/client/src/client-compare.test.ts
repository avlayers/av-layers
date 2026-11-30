import { describe, expect, it, vi } from 'vitest';
import type { CatalogModelEntry } from '@av/contracts/publication';
import { compareModelsAtPoint, comparisonSpread, type ModelComparisonRow } from './client-compare.ts';
import type { PinnedBuild } from './client-types.ts';

// The Alps: inside GFS and ICON-EU, outside every North American model.
const point = { lat: 46.5, lon: 10 };
const validTime = '2026-12-01T12:00:00Z', validTimeMs = Date.parse(validTime);
const frame = (id: string, at: string) => ({ id, validTime: at, intervalStart: at, intervalEnd: at });

function build(model: string, layers: readonly string[], frames = [frame('f012', validTime)]): PinnedBuild {
  return {
    manifest: { model, buildId: `${model}-b`, cycle: '2026-12-01T00:00:00Z', layers, frames, descriptors: { bounds: [-180, -90, 180, 90] } },
    templates: {}, expiresAtMs: Date.now() + 3_600_000
  } as unknown as PinnedBuild;
}

const value = (v: number | null, status = 'valid') => ({ value: v, status, support: 0, interpolated: false, surfaceId: 's' });

function api(options: { catalog?: CatalogModelEntry[] | Error; builds: Record<string, PinnedBuild | Error> }) {
  return {
    catalog: vi.fn(async () => { if (options.catalog instanceof Error) throw options.catalog; return options.catalog ?? []; }),
    latest: vi.fn(async (model: string) => {
      const found = options.builds[model];
      if (!found || found instanceof Error) throw found ?? new Error('404');
      return found;
    }),
    sample: vi.fn(async (pinned: PinnedBuild, request: { frames?: readonly string[] | 'all'; layers?: readonly string[] }) => ({
      frames: [{ id: (request.frames as string[])[0], layers: Object.fromEntries((request.layers ?? []).map(layer => [layer,
        layer === 'usable-lift-msl' ? (pinned.manifest.model === 'gfs' ? value(null, 'no-usable-lift') : value(2100))
          : layer === 'bl-mean-wind-u' ? value(-5) : layer === 'bl-mean-wind-v' ? value(0) : value(layer === 'thermal-velocity' ? 1.8 : 2300)])) }]
    }))
  };
}

const states = (rows: readonly ModelComparisonRow[]) => Object.fromEntries(rows.map(row => [row.model, row.state]));

describe('compareModelsAtPoint', () => {
  it('loads only models whose domain holds the point and reads each at the frame covering the time', async () => {
    const all = ['usable-lift-msl', 'thermal-velocity', 'surface-lcl-msl', 'bl-mean-wind-u', 'bl-mean-wind-v'];
    const client = api({ builds: { gfs: build('gfs', all), 'icon-eu': build('icon-eu', [...all, 'cape-jkg']) } });
    const seen: string[][] = [];
    const rows = await compareModelsAtPoint(client as never, { point, validTimeMs, signal: new AbortController().signal, onRows: next => seen.push(next.map(row => row.state)) });
    expect(states(rows)).toEqual({ gfs: 'ready', 'icon-eu': 'ready', rrfs: 'outside', 'av-wrf': 'outside', 'wrf-va-1km': 'outside', hrdps: 'outside' });
    expect(client.latest.mock.calls.map(call => call[0]).sort()).toEqual(['gfs', 'icon-eu']);
    expect(client.sample.mock.calls.every(call => !(call[1].layers as string[]).includes('cape-jkg'))).toBe(true);
    expect(seen[0]).toContain('loading');
    const icon = rows.find(row => row.model === 'icon-eu')!, gfs = rows.find(row => row.model === 'gfs')!;
    expect(icon.state === 'ready' && icon.values).toEqual({ liftTopMslM: 2100, noLift: false, climbMps: 1.8, lclMslM: 2300, windSpeedMps: 5, windDirectionDeg: 90 });
    expect(gfs.state === 'ready' && [gfs.values.liftTopMslM, gfs.values.noLift]).toEqual([null, true]);
    expect(icon.state === 'ready' && icon.frame.id).toBe('f012');
  });

  it('says which models have no live build, no frame at the time, or failed, and reuses pinned builds', async () => {
    const gfs = build('gfs', ['usable-lift-msl']);
    const client = api({
      catalog: [{ model: 'rrfs', available: true, bounds: [-180, -90, 180, 90] }, { model: 'hrdps', available: false, bounds: [-180, -90, 180, 90] }],
      builds: { 'icon-eu': build('icon-eu', ['usable-lift-msl'], [frame('f001', '2026-11-30T00:00:00Z')]), rrfs: new Error('503') }
    });
    const rows = await compareModelsAtPoint(client as never, { point, validTimeMs, signal: new AbortController().signal, builds: [gfs] });
    expect(states(rows)).toMatchObject({ gfs: 'ready', 'icon-eu': 'no-hour', rrfs: 'unavailable', hrdps: 'unavailable' });
    expect(client.latest).not.toHaveBeenCalledWith('gfs', expect.anything());
    expect(client.latest).not.toHaveBeenCalledWith('hrdps', expect.anything());
  });

  it('rejects when cancelled and publishes nothing after that', async () => {
    const controller = new AbortController(), onRows = vi.fn();
    const client = api({ builds: { gfs: build('gfs', ['usable-lift-msl']) } });
    client.latest.mockImplementation(async () => { controller.abort(); throw new DOMException('aborted', 'AbortError'); });
    await expect(compareModelsAtPoint(client as never, { point, validTimeMs, signal: controller.signal, onRows })).rejects.toThrow();
    expect(onRows).toHaveBeenCalledTimes(1);
  });

  it('measures the spread of ready values only', () => {
    const ready = (liftTopMslM: number | null) => ({ state: 'ready', values: { liftTopMslM } }) as unknown as ModelComparisonRow;
    expect(comparisonSpread([ready(2100), ready(1800), ready(null), { state: 'outside' } as ModelComparisonRow], values => values.liftTopMslM)).toBe(300);
    expect(comparisonSpread([ready(2100)], values => values.liftTopMslM)).toBeNull();
  });
});
