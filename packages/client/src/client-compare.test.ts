import { describe, expect, it, vi } from 'vitest';
import type { CatalogModelEntry } from '@av/contracts/publication';
import { SUPPORT_CLOUD_CAPPED, SUPPORT_CUMULUS } from '@av/contracts/layers';
import { peakNetClimbMps, thermalVelocityForNetClimb } from '@av/contracts/units';
import { starReasonCode } from '@av/soaring';
import { compareModelDays, forcingLineage, hourSampleAt, isCleanPeak, isPeakHazard, strongestClimb, strongestHourClimb, type ModelDaysRow } from './client-compare.ts';
import { ApiClient } from './client-api.ts';
import { formatAltitude, formatClimbRate, pointCardValues } from './client-view.ts';
import { zoneClock } from './client-time.ts';
import { fixturePointFetch, fixturePointSample, fixtureProfileBuild } from '../../../tests/client-point-fixture';
import { fakeFetch } from '../../../tests/client-fetch';
import { starHour } from '../../../tests/hour-fixture';
import { assessHour, type HourAssessment } from './client-assessment.ts';
import type { FrameSampleLayer, PinnedBuild } from './client-types.ts';

// The Alps: inside GFS and ICON-EU, outside every North American model. Local time is UTC+1.
const point = { lat: 46.5, lon: 10 };
const timeZone = 'Europe/Zurich';
const days = ['2026-12-01', '2026-12-02'];
const hourly = (from: string, count: number) => Array.from({ length: count }, (_, i) => {
  const at = new Date(Date.parse(from) + i * 3_600_000).toISOString();
  return { id: `f${String(i).padStart(3, '0')}`, validTime: at, intervalStart: at, intervalEnd: at };
});

function build(model: string, layers: readonly string[], frames = hourly('2026-12-01T00:00:00Z', 48), starMethodId = 'native-star-rating-v9'): PinnedBuild {
  return {
    manifest: {
      model, buildId: `${model}-b`, cycle: '2026-12-01T00:00:00Z', layers, frames,
      descriptors: { bounds: [-180, -90, 180, 90], maxSampleValues: 256, layers: { 'star-rating': { methodId: starMethodId } } }
    },
    templates: {}, expiresAtMs: Date.now() + 3_600_000
  } as unknown as PinnedBuild;
}

const value = (v: number | null, status = 'valid') => ({ value: v, status, support: 0, interpolated: false, surfaceId: 's' });
const all = ['usable-lift-msl', 'thermal-velocity', 'bl-mean-wind-u', 'bl-mean-wind-v'];
const fullCompareLayers = [
  'usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'surface-lcl-msl', 'bl-mean-wind-u', 'bl-mean-wind-v',
  'star-rating', 'star-rating-reason', 'storm-level', 'wind-gust-10m', 'precip-rate', 'cape-jkg'
] as const;
const reason = (factor: Parameters<typeof starReasonCode>[0]['factor']) => starReasonCode({ status: 'valid', stars: 3, factor, flags: 0, checks: 0 }) ?? 0;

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
    const client = api({ builds: { gfs: build('gfs', all), 'icon-eu': build('icon-eu', [...all, 'bl-depth']) } });
    const seen: string[][] = [];
    const rows = await compareModelDays(client as never, { point, days, timeZone, signal: new AbortController().signal, onRows: next => seen.push(next.map(row => row.state)) });
    expect(states(rows)).toEqual({ gfs: 'ready', 'icon-eu': 'ready', icon: 'outside', rrfs: 'outside', 'av-wrf': 'outside', 'wrf-va-1km': 'outside', 'wrf-nz-alps-1p5km': 'outside', hrdps: 'outside' });
    expect(seen[0]).toContain('loading');
    // December daylight gives 18 hourly samples over two days, sampled once per model without non-compare layers.
    expect(client.sample).toHaveBeenCalledTimes(2);
    expect(client.sample.mock.calls[0]![1].frames).toHaveLength(18);
    expect(client.sample.mock.calls.every(call => !(call[1].layers as string[]).includes('bl-depth'))).toBe(true);
    const icon = rows.find(row => row.model === 'icon-eu')!, gfs = rows.find(row => row.model === 'gfs')!;
    if (icon.state !== 'ready' || gfs.state !== 'ready') throw new Error('not ready');
    // Climb is the peak net climb of the strongest w* hour.
    expect(icon.days['2026-12-01']).toEqual({ climbMps: peakNetClimbMps(3), climbAt: '2026-12-01T13:00:00.000Z', liftTopMslM: 2400, cloudBase: false, noLift: false, windSpeedMps: 5, windDirectionDeg: 90 });
    expect(icon.days['2026-12-02']).toMatchObject({ climbMps: peakNetClimbMps(1), liftTopMslM: 1800 });
    expect(gfs.days['2026-12-01']).toMatchObject({ climbMps: null, liftTopMslM: null, noLift: true });
    // Unassessed rows keep their raw climb but never win strongestClimb.
    expect(strongestClimb(rows, '2026-12-01')).toBeNull();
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
    // December daylight gives 9 frames; 32 values over 4 layers allows 8 per request.
    expect(client.sample.mock.calls.map(call => (call[1].frames as string[]).length)).toEqual([8, 1]);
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
  const hazardLayers = [...all, 'star-rating', 'star-rating-reason', 'storm-level', 'wind-gust-10m', 'precip-rate', 'cape-jkg'];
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
        'storm-level': value(storm ? 3 : 0),
        'wind-gust-10m': value(5),
        'precip-rate': value(0),
        'cape-jkg': value(storm ? 1200 : 100)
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

it('retains daylight samples with zero extra fetches, matches exact UTC instants across offsets, and leaves 3-hourly off-hours null (#488)', async () => {
  // ICON-EU has 3-hourly tail frames (09Z, 12Z, 15Z, 18Z); GFS has hourly frames across 08Z–17Z.
  const threeHourly = ['2026-12-01T09:00:00.000Z', '2026-12-01T12:00:00.000Z', '2026-12-01T15:00:00.000Z', '2026-12-01T18:00:00.000Z']
    .map((at, i) => ({ id: `f3_${i}`, validTime: at, intervalStart: at, intervalEnd: at }));
  const assessedLayers = [...all, 'star-rating', 'star-rating-reason', 'storm-level', 'wind-gust-10m', 'precip-rate', 'cape-jkg'];
  const client = api({ builds: { gfs: build('gfs', assessedLayers), 'icon-eu': build('icon-eu', assessedLayers, threeHourly) } });
  client.sample.mockImplementation(async (pinned: PinnedBuild, request: { frames?: readonly string[] | 'all'; layers?: readonly string[] }) => ({
    frames: (request.frames as string[]).map(id => {
      const frame = pinned.manifest.frames.find(item => item.id === id)!, hour = new Date(frame.validTime).getUTCHours();
      // Distinct BL wind per hour so same-hour vs peak-hour wind is verifiable.
      const read: Record<string, ReturnType<typeof value>> = {
        'usable-lift-msl': value(2000 + hour * 10),
        'thermal-velocity': value(pinned.manifest.model === 'gfs' ? (hour === 12 ? 2.5 : 3.2) : 2.8),
        'bl-mean-wind-u': value(-(hour - 8)),
        'bl-mean-wind-v': value(0),
        'star-rating': value(4),
        'star-rating-reason': value(3),
        'storm-level': value(0),
        'wind-gust-10m': value(5),
        'precip-rate': value(0),
        'cape-jkg': value(100)
      };
      return { id, layers: Object.fromEntries((request.layers ?? []).map(layer => [layer, read[layer]!])) };
    })
  }));
  const rows = await compareModelDays(client as never, { point, days: ['2026-12-01'], timeZone, signal: new AbortController().signal });
  // Still exactly 1 /sample and 1 /latest per covering model.
  expect(client.sample).toHaveBeenCalledTimes(2);
  expect(client.latest).toHaveBeenCalledTimes(2);
  const gfs = rows.find(row => row.model === 'gfs')!, icon = rows.find(row => row.model === 'icon-eu')!;
  if (gfs.state !== 'ready' || icon.state !== 'ready') throw new Error('not ready');
  // 9 daylight hours (07–15 UTC) retained on GFS; 3 frames (09Z, 12Z, 15Z) retained on 3-hourly ICON-EU.
  expect(Object.keys(gfs.hours ?? {})).toHaveLength(9);
  expect(Object.keys(icon.hours ?? {})).toHaveLength(3);
  // Exact UTC instant matching works across ISO timezone offsets (13:00+01:00 === 12:00Z).
  expect(hourSampleAt(gfs, '2026-12-01T13:00:00+01:00')).toMatchObject({ validTime: '2026-12-01T12:00:00.000Z', windSpeedMps: 4 });
  expect(hourSampleAt(icon, '2026-12-01T13:00:00+01:00')).toMatchObject({ validTime: '2026-12-01T12:00:00.000Z', windSpeedMps: 4 });
  // 13Z off-hour between 12Z and 15Z is present on hourly GFS and null on 3-hourly ICON-EU (never interpolated).
  expect(hourSampleAt(gfs, '2026-12-01T13:00:00Z')).toMatchObject({ validTime: '2026-12-01T13:00:00.000Z', windSpeedMps: 5 });
  expect(hourSampleAt(icon, '2026-12-01T13:00:00Z')).toBeNull();
  // strongestHourClimb selects the stronger clean climb at 12Z.
  expect(strongestHourClimb(rows, '2026-12-01T12:00:00Z')).toBe(peakNetClimbMps(2.8));
});

it('resolves parent-forcing lineage for nested WRF models (#488)', () => {
  const row = (model: string, cycle: string, forcingCycle?: string): ModelDaysRow => ({
    model, label: model, spacingM: 1500, state: 'ready',
    build: { manifest: { model, cycle, source: forcingCycle ? { forcingCycle } : {} }, expiresAtMs: Date.now() + 3_600_000 } as unknown as PinnedBuild,
    days: {}
  });
  expect(forcingLineage(row('av-wrf', '2026-12-14T00:00:00Z', '2026-12-13T18:00:00Z'))).toEqual({ parentModel: 'icon-eu', label: 'forced by ICON-EU 18Z' });
  expect(forcingLineage(row('wrf-va-1km', '2026-12-14T12:00:00Z', '2026-12-14T06:00:00Z'))).toEqual({ parentModel: 'rrfs', label: 'forced by RRFS 06Z' });
  expect(forcingLineage(row('wrf-nz-alps-1p5km', '2026-12-14T12:00:00Z', '2026-12-14T06:00:00Z'))).toEqual({ parentModel: 'icon', label: 'forced by ICON 06Z' });
  expect(forcingLineage(row('av-wrf', '2026-12-14T00:00:00Z'))).toEqual({ parentModel: 'icon-eu', label: 'forced by ICON-EU' });
  expect(forcingLineage(row('gfs', '2026-12-14T00:00:00Z'))).toBeNull();
});

it('excludes a 5-star donor when the sampled gust or rain reaches the hazard threshold', () => {
  const source = build('gfs', fullCompareLayers);
  const clean = (kmh: number, rain: number) => isCleanPeak({ assessment: assessHour(starHour(5, 'climb', 0, {
    'wind-gust-10m': kmh / 3.6, 'precip-rate': rain, 'cape-jkg': 0, 'storm-level': 0
  }), source) });
  expect(clean(43.9, 0.99)).toBe(true);
  for (const gust of [44, 44.28]) expect(clean(gust, 0)).toBe(false);
  for (const rain of [1, 1.35]) expect(clean(0, rain)).toBe(false);
});

it('requires a complete, non-hazard assessment for strongestClimb and strongestHourClimb (#561)', () => {
  const validTime = '2026-12-01T12:00:00.000Z';
  const day = '2026-12-01';
  const baseAssessment: HourAssessment = {
    status: 'valid', stars: 4, factor: 'climb', limit: 'climb',
    hazards: [], advisories: [], missing: [], windChecks: 'read', lowCloud: false, boundaryIncomplete: false, hazardInputs: 'unknown',
    gust: { state: 'value', kmh: 18 }, rain: { state: 'value', mmPerHour: 0 }, cape: { state: 'value', jkg: 100 }, stormLevel: { kind: 'level', level: 0 }
  };
  const makeRow = (model: 'gfs' | 'icon-eu' | 'icon' | 'rrfs', climbMps: number, assessment?: HourAssessment | null): ModelDaysRow => ({
    model, label: model, spacingM: 7000, state: 'ready',
    build: build(model, all),
    days: { [day]: { climbMps, climbAt: validTime, liftTopMslM: 2200, cloudBase: false, noLift: false, windSpeedMps: 4, windDirectionDeg: 270, ...(assessment !== undefined ? { assessment } : {}) } },
    hours: { [validTime]: { validTime, climbMps, liftTopMslM: 2200, cloudBase: false, noLift: false, windSpeedMps: 4, windDirectionDeg: 270, ...(assessment !== undefined ? { assessment } : {}) } }
  });

  const clean = makeRow('gfs', 2.0, baseAssessment);
  const unrated = makeRow('icon-eu', 3.0);
  const unavailable = makeRow('icon', 3.1, { ...baseAssessment, status: 'unavailable', stars: null, factor: null, limit: null });
  const incompleteStorm = makeRow('rrfs', 3.2, { ...baseAssessment, missing: ['storm'] });
  const incompleteReason = makeRow('icon-eu', 3.3, { ...baseAssessment, factor: null, limit: null, missing: ['reason'] });
  const incompleteWind = makeRow('icon', 3.4, { ...baseAssessment, missing: ['wind-profile'] });
  const hazardStatus = makeRow('icon-eu', 3.5, { ...baseAssessment, status: 'hazard', stars: null, hazards: [{ id: 'storm', level: 3 }] });
  const validWithHazard = makeRow('rrfs', 3.6, { ...baseAssessment, hazards: [{ id: 'storm-ring' }] });

  expect(isCleanPeak({ assessment: baseAssessment })).toBe(true);
  expect(isCleanPeak({ assessment: undefined })).toBe(false);
  expect(isCleanPeak({ assessment: null })).toBe(false);
  expect(isCleanPeak({ assessment: { ...baseAssessment, status: 'unavailable' } })).toBe(false);
  expect(isCleanPeak({ assessment: { ...baseAssessment, missing: ['storm'] } })).toBe(false);
  expect(isCleanPeak({ assessment: { ...baseAssessment, hazards: [{ id: 'storm-ring' }] } })).toBe(false);
  expect(isCleanPeak({ assessment: { ...baseAssessment, windChecks: 'unknown' } })).toBe(false);
  expect(isCleanPeak({ assessment: { ...baseAssessment, factor: 'hazard-data-missing', limit: 'hazard-data-missing', stars: 3 } })).toBe(false);
  expect(isCleanPeak({ assessment: { ...baseAssessment, factor: 'night', limit: 'night', stars: 0 } })).toBe(false);
  expect(isCleanPeak({ assessment: { ...baseAssessment, stars: 0 } })).toBe(false);
  expect(isCleanPeak({ assessment: { ...baseAssessment, gust: { state: 'unread' } } })).toBe(false);
  expect(isCleanPeak({ assessment: { ...baseAssessment, gust: { state: 'missing' } } })).toBe(false);
  expect(isCleanPeak({ assessment: { ...baseAssessment, rain: { state: 'unread' } } })).toBe(false);
  expect(isCleanPeak({ assessment: { ...baseAssessment, rain: { state: 'missing' } } })).toBe(false);
  expect(isCleanPeak({ assessment: { ...baseAssessment, cape: { state: 'unread' } } })).toBe(false);
  expect(isCleanPeak({ assessment: { ...baseAssessment, cape: { state: 'missing' } } })).toBe(false);
  expect(isCleanPeak({ assessment: { ...baseAssessment, stormLevel: { kind: 'absent' } } })).toBe(false);
  expect(isCleanPeak({ assessment: { ...baseAssessment, stormLevel: { kind: 'unknown' } } })).toBe(false);

  // Clean 2.0 m/s row wins over stronger unrated, unavailable, incompletely checked, and hazard rows.
  for (const contender of [unrated, unavailable, incompleteStorm, incompleteReason, incompleteWind, hazardStatus, validWithHazard]) {
    expect(strongestClimb([contender, clean], day)).toBe(2.0);
    expect(strongestHourClimb([contender, clean], validTime)).toBe(2.0);
  }
  // Without any cleanly checked row, both return null.
  expect(strongestClimb([unrated, unavailable, incompleteStorm, hazardStatus, validWithHazard], day)).toBeNull();
  expect(strongestHourClimb([unrated, unavailable, incompleteStorm, hazardStatus, validWithHazard], validTime)).toBeNull();
});

it('keeps raw climbs on unassessed and incompletely checked rows while gating strongestClimb (#561)', async () => {
  const frames = hourly('2026-12-01T12:00:00Z', 1);
  const assessedLayers = [...all, 'star-rating', 'star-rating-reason', 'storm-level', 'wind-gust-10m', 'precip-rate', 'cape-jkg'];
  const client = api({
    catalog: [
      { model: 'gfs', available: true, bounds: [-180, -90, 180, 90] },
      { model: 'icon-eu', available: true, bounds: [-180, -90, 180, 90] },
      { model: 'icon', available: true, bounds: [-180, -90, 180, 90] }
    ],
    builds: {
      // gfs: unrated (no star/storm layers) with highest climb (w* = 4.0)
      gfs: build('gfs', all, frames),
      // icon-eu: incompletely checked (storm-level unavailable) with middle climb (w* = 3.5)
      'icon-eu': build('icon-eu', assessedLayers, frames),
      // icon: completely assessed clean row with lowest climb (w* = 2.5)
      icon: build('icon', assessedLayers, frames)
    }
  });
  client.sample.mockImplementation(async (pinned: PinnedBuild, request: { frames?: readonly string[] | 'all'; layers?: readonly string[] }) => ({
    frames: (request.frames as string[]).map(id => {
      const m = pinned.manifest.model;
      const read: Record<string, ReturnType<typeof value>> = {
        'usable-lift-msl': value(2400),
        'thermal-velocity': value(m === 'gfs' ? 4.0 : m === 'icon-eu' ? 3.5 : 2.5),
        'bl-mean-wind-u': value(-3),
        'bl-mean-wind-v': value(0),
        'star-rating': value(4),
        'star-rating-reason': value(3),
        'storm-level': m === 'icon-eu' ? value(null, 'unavailable') : value(0),
        'wind-gust-10m': value(5),
        'precip-rate': value(0),
        'cape-jkg': value(100)
      };
      return { id, layers: Object.fromEntries((request.layers ?? []).map(layer => [layer, read[layer]!])) };
    })
  }));
  const rows = await compareModelDays(client as never, { point, days: ['2026-12-01'], timeZone, signal: new AbortController().signal });
  const gfs = rows.find(row => row.model === 'gfs')!, iconEu = rows.find(row => row.model === 'icon-eu')!, icon = rows.find(row => row.model === 'icon')!;
  if (gfs.state !== 'ready' || iconEu.state !== 'ready' || icon.state !== 'ready') throw new Error('not ready');
  // Raw climbs remain present on every row.
  expect(gfs.days['2026-12-01']?.climbMps).toBe(peakNetClimbMps(4.0));
  expect(iconEu.days['2026-12-01']?.climbMps).toBe(peakNetClimbMps(3.5));
  expect(icon.days['2026-12-01']?.climbMps).toBe(peakNetClimbMps(2.5));
  expect(iconEu.days['2026-12-01']?.assessment?.missing).toContain('storm');
  // Only the completely assessed, non-hazard row wins strongestClimb and strongestHourClimb.
  expect(strongestClimb(rows, '2026-12-01')).toBe(peakNetClimbMps(2.5));
  expect(strongestHourClimb(rows, '2026-12-01T12:00:00Z')).toBe(peakNetClimbMps(2.5));
});

it('requests all 12 COMPARE_LAYERS in 1 /sample call per model for a 2-day 18-hour window (#690)', async () => {
  const client = api({ builds: { gfs: build('gfs', fullCompareLayers), 'icon-eu': build('icon-eu', fullCompareLayers) } });
  await compareModelDays(client as never, { point, days, timeZone, signal: new AbortController().signal });
  expect(client.sample).toHaveBeenCalledTimes(2);
  for (const call of client.sample.mock.calls) {
    expect(call[1].layers).toEqual(fullCompareLayers);
    expect(call[1].frames).toHaveLength(18);
  }
  // 3 days (27 hours) at 12 layers pages at floor(256 / 12) = 21 frames -> 2 requests (21 + 6).
  const threeDayClient = api({ builds: { gfs: build('gfs', fullCompareLayers, hourly('2026-12-01T00:00:00Z', 72)), 'icon-eu': new Error('404') } });
  await compareModelDays(threeDayClient as never, { point, days: ['2026-12-01', '2026-12-02', '2026-12-03'], timeZone, signal: new AbortController().signal });
  expect(threeDayClient.sample.mock.calls.map(call => (call[1].frames as string[]).length)).toEqual([21, 6]);
});

it('rejects missing or unread gust, precip, cape, or storm-level from strongestClimb and strongestHourClimb (#690)', async () => {
  const frames = hourly('2026-12-01T12:00:00Z', 1);
  for (const missingLayer of ['wind-gust-10m', 'precip-rate', 'cape-jkg', 'storm-level'] as const) {
    // Case A: layer requested but STATUS_UNAVAILABLE at the point -> missing.
    const unavailableClient = api({
      builds: { gfs: build('gfs', fullCompareLayers, frames), 'icon-eu': build('icon-eu', fullCompareLayers, frames) }
    });
    unavailableClient.sample.mockImplementation(async (pinned: PinnedBuild, request: { frames?: readonly string[] | 'all'; layers?: readonly string[] }) => ({
      frames: (request.frames as string[]).map(id => {
        const incomplete = pinned.manifest.model === 'gfs';
        const read: Record<string, ReturnType<typeof value>> = {
          'usable-lift-msl': value(2500), 'usable-lift-agl': value(2000), 'surface-lcl-msl': value(3000),
          'thermal-velocity': value(incomplete ? 4.0 : 2.5),
          'bl-mean-wind-u': value(-3), 'bl-mean-wind-v': value(0),
          'star-rating': value(4), 'star-rating-reason': value(reason('climb')),
          'storm-level': value(0), 'wind-gust-10m': value(5), 'precip-rate': value(0), 'cape-jkg': value(100)
        };
        if (incomplete) read[missingLayer] = value(null, 'unavailable');
        return { id, layers: Object.fromEntries((request.layers ?? []).map(layer => [layer, read[layer]!])) };
      })
    }));
    const unavailableRows = await compareModelDays(unavailableClient as never, { point, days: ['2026-12-01'], timeZone, signal: new AbortController().signal });
    expect(strongestClimb(unavailableRows, '2026-12-01')).toBe(peakNetClimbMps(2.5));
    expect(strongestHourClimb(unavailableRows, '2026-12-01T12:00:00Z')).toBe(peakNetClimbMps(2.5));

    // Case B: layer omitted from the build -> unread.
    const unreadClient = api({
      builds: {
        gfs: build('gfs', fullCompareLayers.filter(layer => layer !== missingLayer), frames),
        'icon-eu': build('icon-eu', fullCompareLayers, frames)
      }
    });
    unreadClient.sample.mockImplementation(async (pinned: PinnedBuild, request: { frames?: readonly string[] | 'all'; layers?: readonly string[] }) => ({
      frames: (request.frames as string[]).map(id => {
        const incomplete = pinned.manifest.model === 'gfs';
        const read: Record<string, ReturnType<typeof value>> = {
          'usable-lift-msl': value(2500), 'usable-lift-agl': value(2000), 'surface-lcl-msl': value(3000),
          'thermal-velocity': value(incomplete ? 4.0 : 2.5),
          'bl-mean-wind-u': value(-3), 'bl-mean-wind-v': value(0),
          'star-rating': value(4), 'star-rating-reason': value(reason('climb')),
          'storm-level': value(0), 'wind-gust-10m': value(5), 'precip-rate': value(0), 'cape-jkg': value(100)
        };
        return { id, layers: Object.fromEntries((request.layers ?? []).map(layer => [layer, read[layer]!])) };
      })
    }));
    const unreadRows = await compareModelDays(unreadClient as never, { point, days: ['2026-12-01'], timeZone, signal: new AbortController().signal });
    expect(strongestClimb(unreadRows, '2026-12-01')).toBe(peakNetClimbMps(2.5));
    expect(strongestHourClimb(unreadRows, '2026-12-01T12:00:00Z')).toBe(peakNetClimbMps(2.5));
  }
});

it('rejects retained v7 builds with unknown wind checks in favor of checked v9 builds (Wanaka replay, #690)', async () => {
  const wanaka = { lat: -44.7, lon: 169.15 };
  const nzTimeZone = 'Pacific/Auckland'; // UTC+13 in December: 2026-12-15T20:00:00Z = 2026-12-16 09:00 NZDT
  const frames = hourly('2026-12-15T20:00:00Z', 1);
  const iconV7 = build('icon', fullCompareLayers, frames, 'native-star-rating-v7');
  const wrfV9 = build('wrf-nz-alps-1p5km', fullCompareLayers, frames, 'native-star-rating-v9');
  const client = api({
    catalog: [
      { model: 'icon', available: true, bounds: [-180, -90, 180, 90] },
      { model: 'wrf-nz-alps-1p5km', available: true, bounds: [-180, -90, 180, 90] }
    ],
    builds: { icon: iconV7, 'wrf-nz-alps-1p5km': wrfV9 }
  });
  client.sample.mockImplementation(async (pinned: PinnedBuild, request: { frames?: readonly string[] | 'all'; layers?: readonly string[] }) => ({
    frames: (request.frames as string[]).map(id => {
      const climb = pinned.manifest.model === 'icon' ? 1.190 : 0.996;
      const read: Record<string, ReturnType<typeof value>> = {
        'usable-lift-msl': value(2200), 'usable-lift-agl': value(1800), 'surface-lcl-msl': value(2600),
        'thermal-velocity': value(thermalVelocityForNetClimb(climb)),
        'bl-mean-wind-u': value(-4), 'bl-mean-wind-v': value(0),
        'star-rating': value(4), 'star-rating-reason': value(reason('climb')),
        'storm-level': value(0), 'wind-gust-10m': value(6), 'precip-rate': value(0), 'cape-jkg': value(80)
      };
      return { id, layers: Object.fromEntries((request.layers ?? []).map(layer => [layer, read[layer]!])) };
    })
  }));
  const rows = await compareModelDays(client as never, { point: wanaka, days: ['2026-12-16'], timeZone: nzTimeZone, signal: new AbortController().signal });
  const icon = rows.find(row => row.model === 'icon')!, wrf = rows.find(row => row.model === 'wrf-nz-alps-1p5km')!;
  if (icon.state !== 'ready' || wrf.state !== 'ready') throw new Error('not ready');
  expect(icon.days['2026-12-16']?.climbMps).toBeCloseTo(1.190, 3);
  expect(icon.days['2026-12-16']?.assessment?.windChecks).toBe('unknown');
  expect(isCleanPeak(icon.days['2026-12-16'])).toBe(false);
  expect(wrf.days['2026-12-16']?.climbMps).toBeCloseTo(0.996, 3);
  expect(wrf.days['2026-12-16']?.assessment?.windChecks).toBe('read');
  expect(isCleanPeak(wrf.days['2026-12-16'])).toBe(true);
  expect(strongestClimb(rows, '2026-12-16')).toBeCloseTo(0.996, 3);
  expect(strongestHourClimb(rows, '2026-12-15T20:00:00Z')).toBeCloseTo(0.996, 3);
});

it('rejects hazard-data-missing 3★ peaks and excludes post-sunset night hours from claiming a daytime peak (sunsetAlps replay, #690)', async () => {
  // 2026-12-01 at 46.5°N 10°E (Europe/Zurich, UTC+1): 13:00Z = 14:00 CET (day), 16:00Z = 17:00 CET (post-sunset night).
  const frames = [
    { id: 'f013', validTime: '2026-12-01T13:00:00.000Z', intervalStart: '2026-12-01T13:00:00.000Z', intervalEnd: '2026-12-01T13:00:00.000Z' },
    { id: 'f016', validTime: '2026-12-01T16:00:00.000Z', intervalStart: '2026-12-01T16:00:00.000Z', intervalEnd: '2026-12-01T16:00:00.000Z' }
  ];
  const client = api({
    catalog: [
      { model: 'gfs', available: true, bounds: [-180, -90, 180, 90] },
      { model: 'icon-eu', available: true, bounds: [-180, -90, 180, 90] }
    ],
    builds: { gfs: build('gfs', fullCompareLayers, frames), 'icon-eu': build('icon-eu', fullCompareLayers, frames) }
  });
  client.sample.mockImplementation(async (pinned: PinnedBuild, request: { frames?: readonly string[] | 'all'; layers?: readonly string[] }) => ({
    frames: (request.frames as string[]).map(id => {
      const isNight = id === 'f016', isGfs = pinned.manifest.model === 'gfs';
      // GFS: 13Z is 3★ hazard-data-missing at 1.6 m/s; 16Z is 0★ night trailing flux at 1.37 m/s.
      // ICON-EU: 13Z is clean 4★ at 1.0 m/s; 16Z is 0★ night trailing flux at 1.37 m/s (stronger than 13Z, must NOT win day peak).
      const climb = isNight ? 1.37 : isGfs ? 1.6 : 1.0;
      const read: Record<string, ReturnType<typeof value>> = {
        'usable-lift-msl': value(2100), 'usable-lift-agl': value(1600), 'surface-lcl-msl': value(2500),
        'thermal-velocity': value(thermalVelocityForNetClimb(climb)),
        'bl-mean-wind-u': value(-3), 'bl-mean-wind-v': value(0),
        'star-rating': value(isNight ? 0 : isGfs ? 3 : 4),
        'star-rating-reason': value(reason(isNight ? 'night' : isGfs ? 'hazard-data-missing' : 'climb')),
        'storm-level': value(0), 'wind-gust-10m': value(5), 'precip-rate': value(0), 'cape-jkg': value(80)
      };
      return { id, layers: Object.fromEntries((request.layers ?? []).map(layer => [layer, read[layer]!])) };
    })
  }));
  const rows = await compareModelDays(client as never, { point, days: ['2026-12-01'], timeZone, selectedMs: Date.parse('2026-12-01T16:00:00Z'), signal: new AbortController().signal });
  const gfs = rows.find(row => row.model === 'gfs')!, iconEu = rows.find(row => row.model === 'icon-eu')!;
  if (gfs.state !== 'ready' || iconEu.state !== 'ready') throw new Error('not ready');
  // Post-sunset night hour (1.37 m/s at 16Z) does not overwrite ICON-EU's daytime peak (1.0 m/s at 13Z).
  expect(iconEu.days['2026-12-01']?.climbAt).toBe('2026-12-01T13:00:00.000Z');
  expect(iconEu.days['2026-12-01']?.climbMps).toBeCloseTo(1.0, 3);
  // GFS's 3★ hazard-data-missing peak at 13Z keeps its raw climb (1.6 m/s) but loses strongestClimb to ICON-EU's checked 4★ row.
  expect(gfs.days['2026-12-01']?.climbMps).toBeCloseTo(1.6, 3);
  expect(isCleanPeak(gfs.days['2026-12-01'])).toBe(false);
  expect(strongestClimb(rows, '2026-12-01')).toBeCloseTo(1.0, 3);
  expect(strongestHourClimb(rows, '2026-12-01T13:00:00Z')).toBeCloseTo(1.0, 3);
  // At 16Z (Selected Hour), raw trailing-flux climb is retained, but night hours never win strongestHourClimb.
  expect(hourSampleAt(iconEu, '2026-12-01T16:00:00Z')?.climbMps).toBeCloseTo(1.37, 3);
  expect(isCleanPeak(hourSampleAt(iconEu, '2026-12-01T16:00:00Z'))).toBe(false);
  expect(strongestHourClimb(rows, '2026-12-01T16:00:00Z')).toBeNull();
});

it('samples a selected polar night hour once without inventing a daylight peak', async () => {
  const client = api({
    catalog: [{ model: 'gfs', available: true, bounds: [-180, -90, 180, 90] }],
    builds: { gfs: build('gfs', all), 'icon-eu': new Error('404') },
  });
  const selectedMs = Date.parse('2026-12-01T11:00Z');
  const rows = await compareModelDays(client as never, {
    point: { lat: 69.65, lon: 18.95 }, days: ['2026-12-01'], timeZone: 'Europe/Oslo', selectedMs,
    signal: new AbortController().signal,
  });
  const row = rows.find(r => r.model === 'gfs')!;
  expect(row.state === 'ready' && row.days['2026-12-01']).toBeNull();
  expect(hourSampleAt(row, selectedMs)?.validTime).toBe(new Date(selectedMs).toISOString());
  expect(client.sample.mock.calls[0]![1].frames).toEqual(['f011']);
});

it('marks a cut-off run partial and deduplicates the selected daylight frame', async () => {
  const frames = hourly('2026-12-01T11:00:00Z', 3);
  const client = api({ builds: { gfs: build('gfs', all, frames), 'icon-eu': new Error('404') } });
  const rows = await compareModelDays(client as never, {
    point, days: [days[0]!], timeZone, selectedMs: Date.parse(frames[1]!.validTime), signal: new AbortController().signal,
  });
  const row = rows.find(r => r.model === 'gfs')!;
  expect(row.state === 'ready' && row.days[days[0]!]?.partial).toEqual({ received: 3, expected: 9 });
  expect(client.sample.mock.calls[0]![1].frames).toEqual(frames.map(f => f.id));
});

describe('reconciled point headline vs Selected Hour model comparison (#865)', () => {
  interface PairedFixture {
    readonly name: string;
    readonly model: 'gfs' | 'icon-eu' | 'icon' | 'rrfs' | 'av-wrf';
    readonly point: { readonly lat: number; readonly lon: number };
    readonly timeZone: string;
    readonly day: string;
    readonly frameId: string;
    readonly sample: {
      readonly liftMsl: FrameSampleLayer;
      readonly liftAgl: FrameSampleLayer;
      readonly wStar: FrameSampleLayer;
      readonly lcl: FrameSampleLayer;
      readonly u10: number;
      readonly v10: number;
      readonly blU: number;
      readonly blV: number;
    };
    /** Single-donor /profile scalars that intentionally disagree with bilinear /sample. */
    readonly profile: {
      readonly wStar: FrameSampleLayer;
      readonly lcl: FrameSampleLayer;
      readonly u10: number;
      readonly v10: number;
    };
    /** Ground-truth headline values derived from `/sample` (not `/profile` and never vacuous). */
    readonly expected: {
      readonly climbMps: number | null;
      readonly liftMslM: number | null;
      readonly cloudBase: boolean;
      readonly noLift: boolean;
    };
  }

  const cell = (v: number | null, status: FrameSampleLayer['status'] = 'valid', support = 0, interpolated = true, surfaceId = 'native'): FrameSampleLayer =>
    ({ value: v, status, support, interpolated, surfaceId });

  function modelProfileBuild(model: PairedFixture['model'], frameHours: readonly number[]): PinnedBuild {
    const built = fixtureProfileBuild({ frameHours, mapFrameCount: frameHours.length });
    built.manifest.model = model;
    built.manifest.buildId = `${model}-pinned-865`;
    built.manifest.descriptors.bounds = [-180, -90, 180, 90];
    return built;
  }

  const pairedFixtures: readonly PairedFixture[] = [
    {
      name: 'Alps / GFS dry convective climb (87 ft/min sample-vs-profile w* gap)',
      model: 'gfs',
      point: { lat: 46.5, lon: 10 },
      timeZone: 'Europe/Zurich',
      day: '2026-12-01',
      frameId: 'f012',
      sample: {
        liftMsl: cell(2650, 'valid', 0, true, 'gfs-fine'),
        liftAgl: cell(1150, 'valid', 0, true, 'gfs-fine'),
        wStar: cell(thermalVelocityForNetClimb(1.82), 'valid', 0, true, 'gfs-native'),
        lcl: cell(3100, 'valid', 0, true, 'gfs-native'),
        u10: 0, v10: 2.5, blU: -6, blV: 0
      },
      profile: {
        wStar: cell(thermalVelocityForNetClimb(2.26), 'valid', 0, false, 'gfs-native'),
        lcl: cell(2900, 'valid', 0, false, 'gfs-native'),
        u10: 0, v10: -4.2
      },
      expected: { climbMps: 1.82, liftMslM: 2650, cloudBase: false, noLift: false }
    },
    {
      name: 'Alps / ICON-EU cumulus-capped ceiling (50.3 m sample-vs-profile LCL gap)',
      model: 'icon-eu',
      point: { lat: 46.5, lon: 10 },
      timeZone: 'Europe/Zurich',
      day: '2026-12-01',
      frameId: 'f012',
      sample: {
        liftMsl: cell(2820, 'valid', SUPPORT_CUMULUS, true, 'gfs-fine'),
        liftAgl: cell(1320, 'valid', SUPPORT_CUMULUS, true, 'gfs-fine'),
        wStar: cell(thermalVelocityForNetClimb(1.45), 'valid', SUPPORT_CUMULUS, true, 'gfs-native'),
        lcl: cell(2410.4, 'valid', 0, true, 'gfs-native'),
        u10: 1.2, v10: 1.8, blU: -4, blV: 3
      },
      profile: {
        wStar: cell(thermalVelocityForNetClimb(1.62), 'valid', 0, false, 'gfs-native'),
        lcl: cell(2460.7, 'valid', 0, false, 'gfs-native'),
        u10: -3, v10: 0
      },
      expected: { climbMps: 1.45, liftMslM: 2410.4, cloudBase: true, noLift: false }
    },
    {
      name: 'Alps / AV-WRF shallow cloud cap leaves no climbable depth (missing climb)',
      model: 'av-wrf',
      point: { lat: 46.5, lon: 10 },
      timeZone: 'Europe/Zurich',
      day: '2026-12-01',
      frameId: 'f012',
      sample: {
        liftMsl: cell(2400, 'valid', SUPPORT_CLOUD_CAPPED, true, 'gfs-fine'),
        liftAgl: cell(900, 'valid', SUPPORT_CLOUD_CAPPED, true, 'gfs-fine'),
        wStar: cell(thermalVelocityForNetClimb(2.1), 'valid', SUPPORT_CLOUD_CAPPED, true, 'gfs-native'),
        lcl: cell(1502, 'valid', 0, true, 'gfs-native'),
        u10: 2, v10: 0, blU: 0, blV: -5
      },
      profile: {
        wStar: cell(thermalVelocityForNetClimb(2.5), 'valid', 0, false, 'gfs-native'),
        lcl: cell(2900, 'valid', 0, false, 'gfs-native'),
        u10: -2, v10: 0
      },
      expected: { climbMps: null, liftMslM: 1502, cloudBase: true, noLift: false }
    },
    {
      name: 'Wanaka / ICON no usable lift',
      model: 'icon',
      point: { lat: -44.7, lon: 169.15 },
      timeZone: 'Pacific/Auckland',
      day: '2026-12-01',
      frameId: 'f001',
      sample: {
        liftMsl: cell(null, 'no-usable-lift', 0, false, 'gfs-fine'),
        liftAgl: cell(0, 'no-usable-lift', 0, false, 'gfs-fine'),
        wStar: cell(0.4, 'valid', 0, true, 'gfs-native'),
        lcl: cell(2200, 'valid', 0, true, 'gfs-native'),
        u10: 1.5, v10: 0, blU: -7, blV: 0
      },
      profile: {
        wStar: cell(2.4, 'valid', 0, false, 'gfs-native'),
        lcl: cell(2300, 'valid', 0, false, 'gfs-native'),
        u10: 0, v10: 3
      },
      expected: { climbMps: null, liftMslM: null, cloudBase: false, noLift: true }
    },
    {
      name: 'Torrey / RRFS unavailable lift state',
      model: 'rrfs',
      point: { lat: 32.9, lon: -117.25 },
      timeZone: 'America/Los_Angeles',
      day: '2026-12-01',
      frameId: 'f018',
      sample: {
        liftMsl: cell(null, 'unavailable', 0, false, 'gfs-fine'),
        liftAgl: cell(null, 'unavailable', 0, false, 'gfs-fine'),
        wStar: cell(2.1, 'valid', 0, true, 'gfs-native'),
        lcl: cell(1950, 'valid', 0, true, 'gfs-native'),
        u10: 3, v10: 1, blU: -2, blV: 4
      },
      profile: {
        wStar: cell(2.8, 'valid', 0, false, 'gfs-native'),
        lcl: cell(2100, 'valid', 0, false, 'gfs-native'),
        u10: -1, v10: -1
      },
      expected: { climbMps: null, liftMslM: null, cloudBase: false, noLift: false }
    }
  ];

  function createPairedApi(buildsByModel: ReadonlyMap<PairedFixture['model'], { readonly build: PinnedBuild; readonly fixture: PairedFixture }>) {
    const fetchImpl = fakeFetch(async input => {
      const url = new URL(input);
      if (url.pathname === '/v1/catalog') {
        const models = [...buildsByModel.values()].map(({ build: b }) => ({
          model: b.manifest.model, available: true, latestBuildId: b.manifest.buildId, bounds: [-180, -90, 180, 90]
        }));
        return new Response(JSON.stringify({ version: 1, models }));
      }
      const match = [...buildsByModel.values()].find(({ build: b }) => url.pathname.includes(`/${b.manifest.model}/`));
      if (!match) return new Response(null, { status: 404 });
      const { build: b, fixture: f } = match;
      if (url.pathname.endsWith('/sample')) {
        const payload = fixturePointSample(b, input);
        for (const frame of payload.frames) {
          if (frame.layers['usable-lift-msl']) frame.layers['usable-lift-msl'] = f.sample.liftMsl;
          if (frame.layers['usable-lift-agl']) frame.layers['usable-lift-agl'] = f.sample.liftAgl;
          if (frame.layers['thermal-velocity']) frame.layers['thermal-velocity'] = f.sample.wStar;
          if (frame.layers['surface-lcl-msl']) frame.layers['surface-lcl-msl'] = f.sample.lcl;
          if (frame.layers['wind-10m-u']) frame.layers['wind-10m-u'] = cell(f.sample.u10, 'valid', 0, true, 'gfs-native');
          if (frame.layers['wind-10m-v']) frame.layers['wind-10m-v'] = cell(f.sample.v10, 'valid', 0, true, 'gfs-native');
          if (frame.layers['bl-mean-wind-u']) frame.layers['bl-mean-wind-u'] = cell(f.sample.blU, 'valid', 0, true, 'gfs-native');
          if (frame.layers['bl-mean-wind-v']) frame.layers['bl-mean-wind-v'] = cell(f.sample.blV, 'valid', 0, true, 'gfs-native');
        }
        return new Response(JSON.stringify(payload));
      }
      if (url.pathname.endsWith('/profile')) {
        const payload = fixturePointFetch(b, input) as { frames: Array<{ layers: Record<string, FrameSampleLayer> }> };
        for (const frame of payload.frames) {
          if (frame.layers['thermal-velocity']) frame.layers['thermal-velocity'] = f.profile.wStar;
          if (frame.layers['surface-lcl-msl']) frame.layers['surface-lcl-msl'] = f.profile.lcl;
          if (frame.layers['wind-10m-u']) frame.layers['wind-10m-u'] = cell(f.profile.u10, 'valid', 0, false, 'gfs-native');
          if (frame.layers['wind-10m-v']) frame.layers['wind-10m-v'] = cell(f.profile.v10, 'valid', 0, false, 'gfs-native');
        }
        return new Response(JSON.stringify(payload));
      }
      return new Response(null, { status: 404 });
    });
    const firstBuild = [...buildsByModel.values()][0]!.build;
    return new ApiClient({ baseUrl: 'https://api.test', fetchImpl, now: () => Date.parse(firstBuild.manifest.createdAt) });
  }

  it.each(pairedFixtures)('matches peak net climb, ceiling, and missing state identically for $name', async fixture => {
    const hour = Number(fixture.frameId.slice(1));
    const pinnedBuild = modelProfileBuild(fixture.model, [hour]);
    const validTime = pinnedBuild.manifest.frames[0]!.validTime;
    const localDay = zoneClock(Date.parse(validTime), fixture.timeZone)!.day;
    const client = createPairedApi(new Map([[fixture.model, { build: pinnedBuild, fixture }]]));

    const series = await client.pointSeries(pinnedBuild, fixture.point).load('day', undefined, { frameId: fixture.frameId });
    const pointFrame = series.frames.find(f => f.id === fixture.frameId)!;
    const card = pointCardValues(pointFrame, pinnedBuild);

    const rows = await compareModelDays(client, {
      point: fixture.point,
      days: [localDay],
      timeZone: fixture.timeZone,
      selectedMs: Date.parse(validTime),
      pinned: [pinnedBuild],
      signal: new AbortController().signal,
      now: () => Date.parse(pinnedBuild.manifest.createdAt)
    });
    const row = rows.find(r => r.model === fixture.model)!;
    expect(row.state).toBe('ready');
    const compared = hourSampleAt(row, validTime)!;
    expect(compared).not.toBeNull();

    // Ground-truth assertions against `/sample` values (prevents vacuous null === null passes).
    if (fixture.expected.climbMps === null) expect(card.climbMps).toBeNull();
    else expect(card.climbMps).toBeCloseTo(fixture.expected.climbMps, 6);
    expect(card.liftMslM).toBe(fixture.expected.liftMslM);
    expect(card.cloudBase).toBe(fixture.expected.cloudBase);
    expect(card.noLift).toBe(fixture.expected.noLift);

    // Exact raw and rounded display equality in both metric and imperial units.
    expect(card.climbMps).toBe(compared.climbMps);
    expect(card.liftMslM).toBe(compared.liftTopMslM);
    expect(card.cloudBase).toBe(compared.cloudBase);
    expect(card.noLift).toBe(compared.noLift);
    for (const units of ['metric', 'imperial'] as const) {
      expect(formatClimbRate(card.climbMps, units)).toBe(formatClimbRate(compared.climbMps, units));
      expect(formatAltitude(card.liftMslM, units)).toBe(formatAltitude(compared.liftTopMslM, units));
    }
    // Native sounding profile stays intact, and 10 m / BL-mean / aloft winds remain distinct.
    expect(pointFrame.profile?.status).toBe('valid');
    expect(pointFrame.derived?.effectiveCloudLimitM).toBe(2800);
    expect(card.windMps).toBeCloseTo(Math.hypot(fixture.sample.u10, fixture.sample.v10), 6);
    expect(compared.windSpeedMps).toBeCloseTo(Math.hypot(fixture.sample.blU, fixture.sample.blV), 6);
    expect(card.windMps).not.toBeCloseTo(compared.windSpeedMps!, 2);
  });

  it('stays identically reconciled before and after switching active models at the same site and hour', async () => {
    const alpsFixtures = pairedFixtures.filter(f => f.point.lat === 46.5);
    const entries = new Map(alpsFixtures.map(f => [f.model, { build: modelProfileBuild(f.model, [12]), fixture: f }] as const));
    const gfsBuild = entries.get('gfs')!.build;
    const iconEuBuild = entries.get('icon-eu')!.build;
    const wrfBuild = entries.get('av-wrf')!.build;
    const validTime = gfsBuild.manifest.frames[0]!.validTime;
    const localDay = zoneClock(Date.parse(validTime), timeZone)!.day;
    const client = createPairedApi(entries);

    // 1. Active model starts on GFS; compare loads all three models for the Alps.
    const gfsSeries = await client.pointSeries(gfsBuild, point).load('day', undefined, { frameId: 'f012' });
    const gfsCard = pointCardValues(gfsSeries.frames[0]!, gfsBuild);
    const initialRows = await compareModelDays(client, {
      point, days: [localDay], timeZone, selectedMs: Date.parse(validTime),
      pinned: [gfsBuild],
      builds: [iconEuBuild, wrfBuild],
      signal: new AbortController().signal,
      now: () => Date.parse(gfsBuild.manifest.createdAt)
    });
    const gfsCompared = hourSampleAt(initialRows.find(r => r.model === 'gfs')!, validTime)!;
    expect(gfsCard.climbMps).toBeCloseTo(1.82, 6);
    expect(formatClimbRate(gfsCard.climbMps, 'imperial')).toBe(formatClimbRate(gfsCompared.climbMps, 'imperial'));
    expect(formatAltitude(gfsCard.liftMslM, 'metric')).toBe(formatAltitude(gfsCompared.liftTopMslM, 'metric'));

    // 2. Switch active model to ICON-EU: headline matches BOTH the already-loaded compare row and a refreshed compare.
    const iconSeries = await client.pointSeries(iconEuBuild, point).load('day', undefined, { frameId: 'f012' });
    const iconCard = pointCardValues(iconSeries.frames[0]!, iconEuBuild);
    const existingIconCompared = hourSampleAt(initialRows.find(r => r.model === 'icon-eu')!, validTime)!;
    expect(iconCard.climbMps).toBeCloseTo(1.45, 6);
    expect(iconCard.liftMslM).toBe(2410.4);
    expect(iconCard.climbMps).toBe(existingIconCompared.climbMps);
    expect(iconCard.liftMslM).toBe(existingIconCompared.liftTopMslM);
    expect(iconCard.cloudBase).toBe(existingIconCompared.cloudBase);
    expect(iconCard.noLift).toBe(existingIconCompared.noLift);
    expect(formatClimbRate(iconCard.climbMps, 'imperial')).toBe(formatClimbRate(existingIconCompared.climbMps, 'imperial'));
    expect(formatAltitude(iconCard.liftMslM, 'metric')).toBe(formatAltitude(existingIconCompared.liftTopMslM, 'metric'));

    const refreshedRows = await compareModelDays(client, {
      point, days: [localDay], timeZone, selectedMs: Date.parse(validTime),
      pinned: [iconEuBuild],
      builds: [gfsBuild, wrfBuild],
      signal: new AbortController().signal,
      now: () => Date.parse(iconEuBuild.manifest.createdAt)
    });
    const refreshedIconCompared = hourSampleAt(refreshedRows.find(r => r.model === 'icon-eu')!, validTime)!;
    expect(iconCard.climbMps).toBe(refreshedIconCompared.climbMps);
    expect(iconCard.liftMslM).toBe(refreshedIconCompared.liftTopMslM);
    expect(iconCard.cloudBase).toBe(refreshedIconCompared.cloudBase);

    // 3. Switch active model to AV-WRF (shallow cloud cap -> missing climb): headline and compare agree on null climb & ceiling.
    const wrfSeries = await client.pointSeries(wrfBuild, point).load('day', undefined, { frameId: 'f012' });
    const wrfCard = pointCardValues(wrfSeries.frames[0]!, wrfBuild);
    const wrfCompared = hourSampleAt(refreshedRows.find(r => r.model === 'av-wrf')!, validTime)!;
    expect(wrfCard.climbMps).toBeNull();
    expect(wrfCompared.climbMps).toBeNull();
    expect(wrfCard.liftMslM).toBe(wrfCompared.liftTopMslM);
    expect(wrfCard.cloudBase).toBe(wrfCompared.cloudBase);
    expect(wrfCard.noLift).toBe(wrfCompared.noLift);
  });
});

describe('day peak hazard separation (#935)', () => {
  const frames = [
    { id: 'f011', validTime: '2026-12-01T11:00:00.000Z', intervalStart: '2026-12-01T11:00:00.000Z', intervalEnd: '2026-12-01T11:00:00.000Z' },
    { id: 'f012', validTime: '2026-12-01T12:00:00.000Z', intervalStart: '2026-12-01T12:00:00.000Z', intervalEnd: '2026-12-01T12:00:00.000Z' },
    { id: 'f014', validTime: '2026-12-01T14:00:00.000Z', intervalStart: '2026-12-01T14:00:00.000Z', intervalEnd: '2026-12-01T14:00:00.000Z' }
  ];

  it('keeps the clean 12Z peak and carries a 14Z storm-nearby hour as dayHazard', async () => {
    const client = api({
      catalog: [{ model: 'gfs', available: true, bounds: [-180, -90, 180, 90] }],
      builds: { gfs: build('gfs', fullCompareLayers, frames), 'icon-eu': new Error('404') }
    });
    client.sample.mockImplementation(async (_pinned: PinnedBuild, request: { frames?: readonly string[] | 'all'; layers?: readonly string[] }) => ({
      frames: (request.frames as string[]).map(id => {
        const isStorm = id === 'f014';
        const climb = id === 'f012' ? 2.4 : 1.5;
        const read: Record<string, ReturnType<typeof value>> = {
          'usable-lift-msl': value(2300), 'usable-lift-agl': value(1800), 'surface-lcl-msl': value(2800),
          'thermal-velocity': value(thermalVelocityForNetClimb(climb)),
          'bl-mean-wind-u': value(-3), 'bl-mean-wind-v': value(0),
          'star-rating': isStorm ? value(null, 'hazard') : value(3),
          'star-rating-reason': value(reason(isStorm ? 'storm-nearby' : 'climb')),
          'storm-level': value(0), 'wind-gust-10m': value(5), 'precip-rate': value(0), 'cape-jkg': value(100)
        };
        return { id, layers: Object.fromEntries((request.layers ?? []).map(layer => [layer, read[layer]!])) };
      })
    }));
    const rows = await compareModelDays(client as never, { point, days: ['2026-12-01'], timeZone, signal: new AbortController().signal });
    const gfs = rows.find(row => row.model === 'gfs')!;
    if (gfs.state !== 'ready') throw new Error('not ready');
    const dayPeak = gfs.days['2026-12-01']!;
    expect(dayPeak.climbAt).toBe('2026-12-01T12:00:00.000Z');
    expect(dayPeak.climbMps).toBeCloseTo(2.4, 3);
    expect(dayPeak.assessment?.status).toBe('valid');
    expect(dayPeak.assessment?.stars).toBe(3);
    expect(dayPeak.dayHazard?.at).toBe('2026-12-01T14:00:00.000Z');
    expect(dayPeak.dayHazard?.assessment.hazards).toContainEqual({ id: 'storm-nearby' });
    expect(isPeakHazard(dayPeak)).toBe(true);
    expect(isCleanPeak(dayPeak)).toBe(true);
  });

  it('picks a clean 3★ hour over a stronger hazard hour and ranks the worst daylight hazard', async () => {
    const client = api({
      catalog: [
        { model: 'gfs', available: true, bounds: [-180, -90, 180, 90] },
        { model: 'icon-eu', available: true, bounds: [-180, -90, 180, 90] }
      ],
      builds: { gfs: build('gfs', fullCompareLayers, frames), 'icon-eu': build('icon-eu', fullCompareLayers, frames) }
    });
    client.sample.mockImplementation(async (pinned: PinnedBuild, request: { frames?: readonly string[] | 'all'; layers?: readonly string[] }) => ({
      frames: (request.frames as string[]).map(id => {
        const isGfs = pinned.manifest.model === 'gfs';
        // GFS: 11Z rain hazard (1.8 m/s), 12Z clean 3★ (2.6 m/s), 14Z storm hazard with strongest climb (3.8 m/s).
        // ICON-EU: clean 3★ all day (2.0 m/s).
        const hazardKind = isGfs ? (id === 'f014' ? 'storm' : id === 'f011' ? 'rain' : null) : null;
        const climb = isGfs ? (id === 'f014' ? 3.8 : id === 'f012' ? 2.6 : 1.8) : 2.0;
        const read: Record<string, ReturnType<typeof value>> = {
          'usable-lift-msl': value(2400), 'usable-lift-agl': value(1900), 'surface-lcl-msl': value(2900),
          'thermal-velocity': value(thermalVelocityForNetClimb(climb)),
          'bl-mean-wind-u': value(-3), 'bl-mean-wind-v': value(0),
          'star-rating': hazardKind ? value(null, 'hazard') : value(3),
          'star-rating-reason': value(reason(hazardKind ?? 'climb')),
          'storm-level': value(hazardKind === 'storm' ? 3 : 0),
          'wind-gust-10m': value(5), 'precip-rate': value(hazardKind === 'rain' ? 2 : 0), 'cape-jkg': value(100)
        };
        return { id, layers: Object.fromEntries((request.layers ?? []).map(layer => [layer, read[layer]!])) };
      })
    }));
    const rows = await compareModelDays(client as never, { point, days: ['2026-12-01'], timeZone, signal: new AbortController().signal });
    const gfs = rows.find(row => row.model === 'gfs')!;
    if (gfs.state !== 'ready') throw new Error('not ready');
    const dayPeak = gfs.days['2026-12-01']!;
    // Clean 12Z 3★ wins the day peak over the stronger 14Z storm climb.
    expect(dayPeak.climbAt).toBe('2026-12-01T12:00:00.000Z');
    expect(dayPeak.climbMps).toBeCloseTo(2.6, 3);
    expect(dayPeak.assessment?.stars).toBe(3);
    // dayHazard picks the worse 14Z storm over the 11Z rain.
    expect(dayPeak.dayHazard?.at).toBe('2026-12-01T14:00:00.000Z');
    expect(dayPeak.dayHazard?.assessment.hazards).toContainEqual({ id: 'storm', level: 3 });
    expect(isPeakHazard(dayPeak)).toBe(true);
    expect(isCleanPeak(dayPeak)).toBe(true);
    // Clean 12Z peak (2.6 m/s) still wins strongestClimb over ICON-EU's 2.0 m/s.
    expect(strongestClimb(rows, '2026-12-01')).toBeCloseTo(2.6, 3);
  });
});
