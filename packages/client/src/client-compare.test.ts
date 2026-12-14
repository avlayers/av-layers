import { describe, expect, it, vi } from 'vitest';
import type { CatalogModelEntry } from '@av/contracts/publication';
import { SUPPORT_CLOUD_CAPPED, SUPPORT_CUMULUS } from '@av/contracts/layers';
import { peakNetClimbMps, thermalVelocityForNetClimb } from '@av/contracts/units';
import { compareModelDays, isPeakHazard, strongestClimb, type ModelDaysRow } from './client-compare.ts';
import type { PinnedBuild } from './client-types.ts';

// The Alps: inside GFS and ICON-EU, outside every North American model. Local time is UTC+1.
const point = { lat: 46.5, lon: 10 };
const timeZone = 'Europe/Zurich';
const days = ['2026-12-01', '2026-12-02'];
const hourly = (from: string, count: number) => Array.from({ length: count }, (_, i) => {
  const at = new Date(Date.parse(from) + i * 3_600_000).toISOString();
  return { id: `f${String(i).padStart(3, '0')}`, validTime: at, intervalStart: at, intervalEnd: at };
});

function build(model: string, layers: readonly string[], frames = hourly('2026-12-01T00:00:00Z', 48)): PinnedBuild {
  return {
    manifest: { model, buildId: `${model}-b`, cycle: '2026-12-01T00:00:00Z', layers, frames, descriptors: { bounds: [-180, -90, 180, 90], maxSampleValues: 256 } },
    templates: {}, expiresAtMs: Date.now() + 3_600_000
  } as unknown as PinnedBuild;
}

const value = (v: number | null, status = 'valid') => ({ value: v, status, support: 0, interpolated: false, surfaceId: 's' });
const all = ['usable-lift-msl', 'thermal-velocity', 'bl-mean-wind-u', 'bl-mean-wind-v'];

/** Climb peaks at 13:00 UTC (14:00 local) on day one; GFS has no usable lift. */
function api(options: { catalog?: CatalogModelEntry[] | Error; builds: Record<string, PinnedBuild | Error> }) {
  return {
    catalog: vi.fn(async () => { if (options.catalog instanceof Error) throw options.catalog; return options.catalog ?? []; }),
    latest: vi.fn(async (model: string) => {
      const found = options.builds[model];
      if (!found || found instanceof Error) throw found ?? new Error('404');
      return found;
    }),
    sample: vi.fn(async (pinned: PinnedBuild, request: { frames?: readonly string[] | 'all'; layers?: readonly string[] }) => ({
      frames: (request.frames as string[]).map(id => {
        const frame = pinned.manifest.frames.find(item => item.id === id)!, hour = new Date(frame.validTime).getUTCHours(), first = frame.validTime < '2026-12-02';
        const climb = first ? 3 - Math.abs(hour - 13) * 0.4 : 1;
        return { id, layers: Object.fromEntries((request.layers ?? []).map(layer => [layer,
          layer === 'usable-lift-msl' ? (pinned.manifest.model === 'gfs' ? value(null, 'no-usable-lift') : value(1500 + climb * 300))
            : layer === 'thermal-velocity' ? value(climb) : layer === 'bl-mean-wind-u' ? value(-5) : value(0)])) };
      })
    }))
  };
}

const states = (rows: readonly ModelDaysRow[]) => Object.fromEntries(rows.map(row => [row.model, row.state]));

describe('compareModelDays', () => {
  it('reads each covering model over the days\' flying hours and reports each day\'s peak', async () => {
    const client = api({ builds: { gfs: build('gfs', all), 'icon-eu': build('icon-eu', [...all, 'cape-jkg']) } });
    const seen: string[][] = [];
    const rows = await compareModelDays(client as never, { point, days, timeZone, signal: new AbortController().signal, onRows: next => seen.push(next.map(row => row.state)) });
    expect(states(rows)).toEqual({ gfs: 'ready', 'icon-eu': 'ready', icon: 'outside', rrfs: 'outside', 'av-wrf': 'outside', 'wrf-va-1km': 'outside', 'wrf-nz-alps-1p5km': 'outside', hrdps: 'outside' });
    expect(seen[0]).toContain('loading');
    // 09:00–18:00 local on two days is 20 hours, sampled once per model without cape.
    expect(client.sample).toHaveBeenCalledTimes(2);
    expect(client.sample.mock.calls[0]![1].frames).toHaveLength(20);
    expect(client.sample.mock.calls.every(call => !(call[1].layers as string[]).includes('cape-jkg'))).toBe(true);
    const icon = rows.find(row => row.model === 'icon-eu')!, gfs = rows.find(row => row.model === 'gfs')!;
    if (icon.state !== 'ready' || gfs.state !== 'ready') throw new Error('not ready');
    // Climb is the peak net climb of the strongest w* hour.
    expect(icon.days['2026-12-01']).toEqual({ climbMps: peakNetClimbMps(3), climbAt: '2026-12-01T13:00:00.000Z', liftTopMslM: 2400, cloudBase: false, noLift: false, windSpeedMps: 5, windDirectionDeg: 90 });
    expect(icon.days['2026-12-02']).toMatchObject({ climbMps: peakNetClimbMps(1), liftTopMslM: 1800 });
    expect(gfs.days['2026-12-01']).toMatchObject({ climbMps: null, liftTopMslM: null, noLift: true });
    expect(strongestClimb(rows, '2026-12-01')).toBe(peakNetClimbMps(3));
  });

  it('takes the top and wind from the strongest climb\'s hour, and gives no climb at or below zero net', async () => {
    const client = api({ builds: { gfs: new Error('404'), 'icon-eu': build('icon-eu', all) } });
    client.sample.mockImplementation(async (pinned: PinnedBuild, request: { frames?: readonly string[] | 'all'; layers?: readonly string[] }) => ({
      frames: (request.frames as string[]).map(id => {
        const frame = pinned.manifest.frames.find(item => item.id === id)!, hour = new Date(frame.validTime).getUTCHours(), first = frame.validTime < '2026-12-02';
        // Day one: climb peaks at 11:00 UTC, the top keeps rising to 16:00 and the wind turns with the hour. Day two: weak w*.
        const read = { 'thermal-velocity': first ? 3 - Math.abs(hour - 11) * 0.3 : 0.4, 'usable-lift-msl': 1000 + hour * 100, 'bl-mean-wind-u': hour === 11 ? -4 : -9, 'bl-mean-wind-v': 0 };
        return { id, layers: Object.fromEntries((request.layers ?? []).map(layer => [layer, value(read[layer as keyof typeof read])])) };
      })
    }));
    const rows = await compareModelDays(client as never, { point, days, timeZone, signal: new AbortController().signal });
    const icon = rows.find(row => row.model === 'icon-eu')!;
    if (icon.state !== 'ready') throw new Error('not ready');
    expect(icon.days['2026-12-01']).toMatchObject({ climbAt: '2026-12-01T11:00:00.000Z', liftTopMslM: 2100, windSpeedMps: 4 });
    expect(icon.days['2026-12-02']).toMatchObject({ climbMps: null, climbAt: null });
  });

  it('holds the top under cloud base where the column makes cumulus, as the card and route do', async () => {
    const client = api({ builds: { gfs: new Error('404'), 'icon-eu': build('icon-eu', [...all, 'surface-lcl-msl']) } });
    client.sample.mockImplementation(async (pinned: PinnedBuild, request: { frames?: readonly string[] | 'all'; layers?: readonly string[] }) => ({
      frames: (request.frames as string[]).map(id => {
        const first = pinned.manifest.frames.find(item => item.id === id)!.validTime < '2026-12-02', cu = first ? SUPPORT_CUMULUS : 0;
        const read: Record<string, ReturnType<typeof value>> = { 'thermal-velocity': { ...value(2), support: cu }, 'usable-lift-msl': value(3100), 'surface-lcl-msl': value(2500), 'bl-mean-wind-u': value(0), 'bl-mean-wind-v': value(0) };
        return { id, layers: Object.fromEntries((request.layers ?? []).map(layer => [layer, read[layer]])) };
      })
    }));
    const rows = await compareModelDays(client as never, { point, days, timeZone, signal: new AbortController().signal });
    const icon = rows.find(row => row.model === 'icon-eu')!;
    if (icon.state !== 'ready') throw new Error('not ready');
    expect(client.sample.mock.calls[0]![1].layers).toContain('surface-lcl-msl');
    expect(icon.days['2026-12-01']).toMatchObject({ liftTopMslM: 2500, cloudBase: true });
    // A blue day keeps the top of lift.
    expect(icon.days['2026-12-02']).toMatchObject({ liftTopMslM: 3100, cloudBase: false });
  });

  it('gives null for a day the run does not reach and splits long spans to the value limit', async () => {
    const short = build('gfs', all, hourly('2026-12-01T00:00:00Z', 20));
    (short.manifest.descriptors as { maxSampleValues: number }).maxSampleValues = 32;
    const client = api({ builds: { gfs: short, 'icon-eu': new Error('503') } });
    const rows = await compareModelDays(client as never, { point, days, timeZone, signal: new AbortController().signal });
    expect(states(rows)).toMatchObject({ gfs: 'ready', 'icon-eu': 'unavailable' });
    const gfs = rows.find(row => row.model === 'gfs')!;
    expect(gfs.state === 'ready' && gfs.days['2026-12-02']).toBeNull();
    // 09:00–18:00 local is 08:00–17:00 UTC, 10 frames; 32 values over 4 layers allows 8 per request.
    expect(client.sample.mock.calls.map(call => (call[1].frames as string[]).length)).toEqual([8, 2]);
  });

  it('says which models have no live build and reuses pinned builds', async () => {
    const gfs = build('gfs', ['usable-lift-msl']);
    const client = api({
      catalog: [{ model: 'rrfs', available: true, bounds: [-180, -90, 180, 90] }, { model: 'hrdps', available: false, bounds: [-180, -90, 180, 90] }],
      builds: { 'icon-eu': build('icon-eu', ['usable-lift-msl']), rrfs: new Error('503') }
    });
    const rows = await compareModelDays(client as never, { point, days, timeZone, signal: new AbortController().signal, pinned: [gfs] });
    expect(states(rows)).toMatchObject({ gfs: 'ready', 'icon-eu': 'ready', rrfs: 'unavailable', hrdps: 'unavailable' });
    expect(client.latest).not.toHaveBeenCalledWith('gfs', expect.anything());
    expect(client.latest).not.toHaveBeenCalledWith('hrdps', expect.anything());
  });

  it('reuses an earlier build only while the catalog still serves it', async () => {
    const earlier = build('gfs', ['usable-lift-msl']), id = earlier.manifest.buildId;
    for (const [latestBuildId, fetched] of [[id, false], ['20991231T000000Z-00000000-0000-4000-8000-000000000001', true]] as const) {
      const client = api({ catalog: [{ model: 'gfs', available: true, latestBuildId, bounds: [-180, -90, 180, 90] }], builds: { gfs: build('gfs', ['usable-lift-msl']) } });
      await compareModelDays(client as never, { point, days, timeZone, signal: new AbortController().signal, builds: [earlier] });
      expect(client.latest.mock.calls.some(([model]) => model === 'gfs')).toBe(fetched);
    }
    const offline = api({ catalog: new Error('503'), builds: { gfs: build('gfs', ['usable-lift-msl']) } });
    await compareModelDays(offline as never, { point, days, timeZone, signal: new AbortController().signal, builds: [earlier] });
    expect(offline.latest.mock.calls.some(([model]) => model === 'gfs')).toBe(false);
  });

  it('rejects when cancelled and publishes nothing after that', async () => {
    const controller = new AbortController(), onRows = vi.fn();
    const client = api({ builds: { gfs: build('gfs', ['usable-lift-msl']) } });
    client.latest.mockImplementation(async () => { controller.abort(); throw new DOMException('aborted', 'AbortError'); });
    await expect(compareModelDays(client as never, { point, days, timeZone, signal: controller.signal, onRows })).rejects.toThrow();
    expect(onRows).toHaveBeenCalledTimes(1);
  });
});

it('chooses a supported lift hour over stronger no-lift or missing-lift hours', async () => {
  const frames = hourly('2026-12-01T10:00:00Z', 3);
  const client = api({ builds: { 'icon-eu': build('icon-eu', all, frames) } });
  client.sample.mockImplementation(async () => ({ frames: frames.map((frame, i) => ({ ...frame, layers: {
    'thermal-velocity': value([3, 2, 4][i]!),
    'usable-lift-msl': i === 1 ? value(1800) : value(null, i === 0 ? 'no-usable-lift' : 'unavailable'),
    'bl-mean-wind-u': value(i), 'bl-mean-wind-v': value(0)
  } })) }));
  const rows = await compareModelDays(client as never, { point, days, timeZone, signal: new AbortController().signal });
  const row = rows.find(row => row.model === 'icon-eu')!;
  expect(row.state === 'ready' && row.days[days[0]!]).toMatchObject({ climbMps: peakNetClimbMps(2), climbAt: frames[1]!.validTime, liftTopMslM: 1800, windSpeedMps: 1 });
});

it('assesses star-rating and storm-level layers and excludes hazard peaks from strongestClimb', async () => {
  const hazardLayers = [...all, 'star-rating', 'star-rating-reason', 'storm-level'];
  const frames = hourly('2026-12-01T12:00:00Z', 2);
  const client = api({ builds: { gfs: build('gfs', hazardLayers, frames), 'icon-eu': build('icon-eu', hazardLayers, frames) } });
  // GFS: thunderstorm peak (w* producing ~3.5 m/s net climb, storm-level = 3).
  // ICON-EU: clean 4★ peak (w* producing ~2.2 m/s net climb, storm-level = 0).
  client.sample.mockImplementation(async (pinned: PinnedBuild, request: { frames?: readonly string[] | 'all'; layers?: readonly string[] }) => ({
    frames: (request.frames as string[]).map(id => {
      const storm = pinned.manifest.model === 'gfs';
      const read: Record<string, ReturnType<typeof value>> = {
        'usable-lift-msl': value(2500),
        'thermal-velocity': value(storm ? 4.5 : 3.2),
        'bl-mean-wind-u': value(-3),
        'bl-mean-wind-v': value(0),
        'star-rating': storm ? value(null, 'hazard') : value(4),
        'star-rating-reason': value(storm ? 14 : 3),
        'storm-level': value(storm ? 3 : 0)
      };
      return { id, layers: Object.fromEntries((request.layers ?? []).map(layer => [layer, read[layer]!])) };
    })
  }));
  const rows = await compareModelDays(client as never, { point, days: [days[0]!], timeZone, signal: new AbortController().signal });
  expect(client.sample.mock.calls[0]![1].layers).toEqual(expect.arrayContaining(['star-rating', 'star-rating-reason', 'storm-level']));
  const gfs = rows.find(row => row.model === 'gfs')!, icon = rows.find(row => row.model === 'icon-eu')!;
  if (gfs.state !== 'ready' || icon.state !== 'ready') throw new Error('not ready');
  const gfsPeak = gfs.days[days[0]!]!, iconPeak = icon.days[days[0]!]!;
  expect(gfsPeak.climbMps!).toBeGreaterThan(iconPeak.climbMps!);
  expect(isPeakHazard(gfsPeak)).toBe(true);
  expect(gfsPeak.assessment?.hazards).toContainEqual({ id: 'storm', level: 3 });
  expect(isPeakHazard(iconPeak)).toBe(false);
  expect(iconPeak.assessment?.stars).toBe(4);
  // Clean 4★ model wins strongestClimb over the stronger thunderstorm peak.
  expect(strongestClimb(rows, days[0]!)).toBe(iconPeak.climbMps);
  // If every model is a hazard, strongestClimb returns null.
  expect(strongestClimb([gfs], days[0]!)).toBeNull();
});

it('clips Models Compare peak climb to the subcloud LCL envelope (#486)', async () => {
  const layers = [...all, 'usable-lift-agl', 'surface-lcl-msl'];
  const wStar = thermalVelocityForNetClimb(2.44), groundM = 500;
  const client = api({ builds: { gfs: new Error('404'), 'icon-eu': build('icon-eu', layers) } });
  client.sample.mockImplementation(async (pinned: PinnedBuild, request: { frames?: readonly string[] | 'all'; layers?: readonly string[] }) => ({
    frames: (request.frames as string[]).map(id => {
      const first = pinned.manifest.frames.find(item => item.id === id)!.validTime < '2026-12-02';
      // Day 1: shallow 3.83 m AGL LCL beneath 2,400 m dry depth -> clipped to null.
      // Day 2: deep 1,009 m AGL LCL (> 750 m peak) -> preserves full +2.44 m/s peak.
      const read: Record<string, ReturnType<typeof value>> = {
        'usable-lift-msl': value(groundM + 2400),
        'usable-lift-agl': value(2400),
        'thermal-velocity': { ...value(wStar), support: first ? SUPPORT_CLOUD_CAPPED : SUPPORT_CUMULUS },
        'surface-lcl-msl': value(groundM + (first ? 3.83 : 1009)),
        'bl-mean-wind-u': value(-3),
        'bl-mean-wind-v': value(0),
      };
      return { id, layers: Object.fromEntries((request.layers ?? []).map(layer => [layer, read[layer]!])) };
    })
  }));
  const rows = await compareModelDays(client as never, { point, days, timeZone, signal: new AbortController().signal });
  expect(client.sample.mock.calls[0]![1].layers).toContain('usable-lift-agl');
  const icon = rows.find(row => row.model === 'icon-eu')!;
  if (icon.state !== 'ready') throw new Error('not ready');
  expect(icon.days['2026-12-01']).toMatchObject({ climbMps: null, climbAt: null });
  expect(icon.days['2026-12-02']?.climbMps).toBeCloseTo(2.44, 6);
  expect(icon.days['2026-12-02']).toMatchObject({ liftTopMslM: groundM + 1009, cloudBase: true });
});
