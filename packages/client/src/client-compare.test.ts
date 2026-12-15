import { describe, expect, it, vi } from 'vitest';
import type { CatalogModelEntry } from '@av/contracts/publication';
import { SUPPORT_CLOUD_CAPPED, SUPPORT_CUMULUS } from '@av/contracts/layers';
import { peakNetClimbMps, thermalVelocityForNetClimb } from '@av/contracts/units';
import { compareModelDays, forcingLineage, hourSampleAt, isCleanPeak, isPeakHazard, strongestClimb, strongestHourClimb, type ModelDaysRow } from './client-compare.ts';
import type { HourAssessment } from './client-assessment.ts';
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

it('retains 09–18 local hourly samples with zero extra fetches, matches exact UTC instants across offsets, and leaves 3-hourly off-hours null (#488)', async () => {
  // ICON-EU has 3-hourly tail frames (09Z, 12Z, 15Z, 18Z); GFS has hourly frames across 08Z–17Z.
  const threeHourly = ['2026-12-01T09:00:00.000Z', '2026-12-01T12:00:00.000Z', '2026-12-01T15:00:00.000Z', '2026-12-01T18:00:00.000Z']
    .map((at, i) => ({ id: `f3_${i}`, validTime: at, intervalStart: at, intervalEnd: at }));
  const assessedLayers = [...all, 'star-rating', 'star-rating-reason', 'storm-level'];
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
        'storm-level': value(0)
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
  // 10 local flying hours (09–18 CET = 08–17 UTC) retained on GFS; 3 frames (09Z, 12Z, 15Z) retained on 3-hourly ICON-EU.
  expect(Object.keys(gfs.hours ?? {})).toHaveLength(10);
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

it('requires a complete, non-hazard assessment for strongestClimb and strongestHourClimb (#561)', () => {
  const validTime = '2026-12-01T12:00:00.000Z';
  const day = '2026-12-01';
  const baseAssessment: HourAssessment = {
    status: 'valid', stars: 4, factor: 'climb', limit: 'climb',
    hazards: [], advisories: [], missing: [], windChecks: 'read', lowCloud: false,
    gust: { state: 'unread' }, rain: { state: 'unread' }, stormLevel: { kind: 'level', level: 0 }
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
  const assessedLayers = [...all, 'star-rating', 'star-rating-reason', 'storm-level'];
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
        'storm-level': m === 'icon-eu' ? value(null, 'unavailable') : value(0)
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
