import { describe, expect, it, vi } from 'vitest';
import type { CatalogModelEntry } from '@av/contracts/publication';
import { SUPPORT_CUMULUS } from '@av/contracts/layers';
import { peakNetClimbMps } from '@av/contracts/units';
import { compareModelDays, modelHour, strongestClimb, type ModelDaysRow } from './client-compare.ts';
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
    manifest: { model, buildId: `${model}-b`, cycle: '2026-12-01T00:00:00Z', layers, frames, descriptors: { bounds: [-180, -90, 180, 90], maxSampleValues: 256, layers: {} } },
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
type Ready = Extract<ModelDaysRow, { state: 'ready' }>;
/** A day's peak as the table reads it. */
function peak(row: Ready, day: string) {
  const found = row.days[day], hour = found?.hour, card = hour?.card;
  return found && { climbMps: card?.climbMps ?? null, climbAt: hour?.frame.validTime ?? null, liftTopMslM: card?.liftMslM ?? null, cloudBase: card?.cloudBase ?? false,
    noLift: found.noLift, windSpeedMps: hour?.wind.speedMps ?? null, windDirectionDeg: hour?.wind.directionDeg ?? null };
}

describe('compareModelDays', () => {
  it('reads each covering model over the days\' flying hours and reports each day\'s peak', async () => {
    const client = api({ builds: { gfs: build('gfs', all), 'icon-eu': build('icon-eu', [...all, 'cape-jkg']) } });
    const seen: string[][] = [];
    const rows = await compareModelDays(client as never, { point, days, timeZone, signal: new AbortController().signal, onRows: next => seen.push(next.map(row => row.state)) });
    expect(states(rows)).toEqual({ gfs: 'ready', 'icon-eu': 'ready', icon: 'outside', rrfs: 'outside', 'av-wrf': 'outside', 'wrf-va-1km': 'outside', 'wrf-nz-alps-1p5km': 'outside', hrdps: 'outside' });
    expect(seen[0]).toContain('loading');
    // 09:00–18:00 local on two days is 20 hours, sampled once per model without cape; no selected day samples nothing more.
    expect(client.sample).toHaveBeenCalledTimes(2);
    expect(client.sample.mock.calls[0]![1].frames).toHaveLength(20);
    expect(client.sample.mock.calls.every(call => !(call[1].layers as string[]).includes('cape-jkg'))).toBe(true);
    const icon = rows.find(row => row.model === 'icon-eu')!, gfs = rows.find(row => row.model === 'gfs')!;
    if (icon.state !== 'ready' || gfs.state !== 'ready') throw new Error('not ready');
    // Climb is the peak net climb of the strongest w* hour.
    expect(peak(icon, '2026-12-01')).toEqual({ climbMps: peakNetClimbMps(3), climbAt: '2026-12-01T13:00:00.000Z', liftTopMslM: 2400, cloudBase: false, noLift: false, windSpeedMps: 5, windDirectionDeg: 90 });
    expect(peak(icon, '2026-12-02')).toMatchObject({ climbMps: peakNetClimbMps(1), liftTopMslM: 1800 });
    expect(peak(gfs, '2026-12-01')).toMatchObject({ climbMps: null, liftTopMslM: null, noLift: true });
    expect(strongestClimb([gfs, icon].map(row => row.days['2026-12-01']?.hour?.flyableClimbMps))).toBeNull();
    expect(strongestClimb([peakNetClimbMps(3), null, peakNetClimbMps(1)])).toBe(peakNetClimbMps(3));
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
    expect(peak(icon, '2026-12-01')).toMatchObject({ climbAt: '2026-12-01T11:00:00.000Z', liftTopMslM: 2100, windSpeedMps: 4 });
    expect(peak(icon, '2026-12-02')).toMatchObject({ climbMps: null, climbAt: null });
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
    expect(peak(icon, '2026-12-01')).toMatchObject({ liftTopMslM: 2500, cloudBase: true });
    // A blue day keeps the top of lift.
    expect(peak(icon, '2026-12-02')).toMatchObject({ liftTopMslM: 3100, cloudBase: false });
  });

  it('gives null for a day the run does not reach and splits long spans to the value limit', async () => {
    const short = build('gfs', all, hourly('2026-12-01T00:00:00Z', 20));
    (short.manifest.descriptors as { maxSampleValues: number }).maxSampleValues = 32;
    const client = api({ builds: { gfs: short, 'icon-eu': new Error('503') } });
    const rows = await compareModelDays(client as never, { point, days, timeZone, signal: new AbortController().signal });
    expect(states(rows)).toMatchObject({ gfs: 'ready', 'icon-eu': 'unavailable' });
    const gfs = rows.find(row => row.model === 'gfs')!;
    expect(gfs.state === 'ready' && gfs.days['2026-12-02']).toBeNull();
    // 09:00–18:00 local is 08:00–17:00 UTC, 10 frames of the 20-hour run. 32 values over 4 layers allows 8 per request.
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

  it('samples the peaks once and the selected day once per model, and a new day alone after that', async () => {
    const layers = [...all, 'surface-lcl-msl', 'star-rating', 'star-rating-reason', 'storm-level', 'wind-gust-10m', 'precip-rate', 'cape-jkg'];
    const builds = { gfs: build('gfs', layers, hourly('2026-12-01T00:00:00Z', 96)), 'icon-eu': build('icon-eu', layers, hourly('2026-12-01T00:00:00Z', 96)) };
    const three = ['2026-12-01', '2026-12-02', '2026-12-03'], client = api({ builds });
    const calls = () => client.sample.mock.calls.splice(0).map(([pinned, request]) => [pinned.manifest.model, (request.frames as string[]).length, request.layers!.length]);
    const rows = await compareModelDays(client as never, { point, days: three, timeZone, day: '2026-12-02', signal: new AbortController().signal });
    // Main sampled each hourly model once over three days; the selected hour adds one request: a local day of 10 layers, no CAPE.
    expect(calls().sort()).toEqual([['gfs', 24, 10], ['gfs', 30, 6], ['icon-eu', 24, 10], ['icon-eu', 30, 6]]);
    expect(client.sample.mock.calls.every(call => !(call[1].layers as string[]).includes('cape-jkg'))).toBe(true);
    const icon = rows.find(row => row.model === 'icon-eu')!;
    if (icon.state !== 'ready') throw new Error('not ready');
    expect([icon.day, icon.hours.length, icon.hours[0]!.frame.validTime]).toEqual(['2026-12-02', 24, '2026-12-01T23:00:00.000Z']);
    // Another selected day on the same builds samples that day alone and keeps the peaks; the same day samples nothing.
    const next = await compareModelDays(client as never, { point, days: three, timeZone, day: '2026-12-03', earlier: rows, pinned: Object.values(builds), signal: new AbortController().signal });
    expect(calls().sort()).toEqual([['gfs', 24, 10], ['icon-eu', 24, 10]]);
    const kept = next.find(row => row.model === 'icon-eu')!;
    expect(kept.state === 'ready' && [kept.day, kept.days]).toEqual(['2026-12-03', icon.days]);
    await compareModelDays(client as never, { point, days: three, timeZone, day: '2026-12-03', earlier: next, pinned: Object.values(builds), signal: new AbortController().signal });
    expect(calls()).toEqual([]);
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
  if (row.state !== 'ready') throw new Error('not ready');
  expect(peak(row, days[0]!)).toMatchObject({ climbMps: peakNetClimbMps(2), climbAt: frames[1]!.validTime, liftTopMslM: 1800, windSpeedMps: 1 });
});

describe('the selected hour', () => {
  // Hourly to 12:00 UTC, then 3-hourly frames valid at the end of their interval (15:00 covers 12:00–15:00).
  const frames = [...hourly('2026-12-01T08:00:00Z', 5), ...[15, 18].map((hour, i) => {
    const end = `2026-12-01T${hour}:00:00.000Z`;
    return { id: `g${i}`, validTime: end, intervalStart: new Date(Date.parse(end) - 3 * 3_600_000).toISOString(), intervalEnd: end };
  })];
  /** Climb rises through the day; 11:00 and 18:00 UTC are hazard hours (gusts) with the strongest climb. */
  async function rows(gustSupport?: string) {
    const pinned = build('icon-eu', [...all, 'star-rating', 'wind-gust-10m', 'precip-rate'], frames);
    (pinned.manifest.descriptors as { layers: object }).layers = gustSupport ? { 'wind-gust-10m': { timeSupport: gustSupport } } : {};
    const client = api({ builds: { 'icon-eu': pinned, gfs: new Error('404') } });
    client.sample.mockImplementation(async (_pinned: PinnedBuild, request: { frames?: readonly string[] | 'all'; layers?: readonly string[] }) => ({
      frames: (request.frames as string[]).map(id => {
        const frame = frames.find(item => item.id === id)!, hour = new Date(frame.validTime).getUTCHours(), hazard = hour === 11 || hour === 18;
        const read: Record<string, ReturnType<typeof value>> = {
          'thermal-velocity': value(hazard ? 5 : hour / 4), 'usable-lift-msl': value(2000), 'bl-mean-wind-u': value(-3), 'bl-mean-wind-v': value(0),
          'star-rating': hazard ? value(null, 'hazard') : value(3), 'wind-gust-10m': value(10), 'precip-rate': value(hour === 15 ? 1.2 : 0)
        };
        return { ...frame, layers: Object.fromEntries((request.layers ?? []).map(layer => [layer, read[layer]])) };
      })
    }));
    const found = (await compareModelDays(client as never, { point, days: ['2026-12-01'], timeZone, day: '2026-12-01', signal: new AbortController().signal })).find(row => row.model === 'icon-eu')!;
    if (found.state !== 'ready') throw new Error('not ready');
    return found;
  }

  it('reads the exact frame, or else the next frame within 2 h', async () => {
    const row = await rows('interval-maximum');
    expect(modelHour(row, '2026-12-01T10:00:00Z')).toMatchObject({ frame: { validTime: '2026-12-01T10:00:00.000Z' }, gustMax: true, rainMmPerHour: 0 });
    // 13:00 and 14:00 read the 15:00 frame, valid 2 h and 1 h later.
    expect(modelHour(row, '2026-12-01T13:00:00.000Z')).toMatchObject({ frame: { id: 'g0' }, rainMmPerHour: 1.2 });
    expect(modelHour(row, '2026-12-01T14:00:00Z')?.frame.id).toBe('g0');
    expect(modelHour(row, '2026-12-01T15:00:00Z')?.frame.id).toBe('g0');
    expect(modelHour(row, '2026-12-01T16:00:00Z')?.frame.id).toBe('g1');
    expect((await rows('instant')).hours[0]!.gustMax).toBe(false);
  });

  it('has no hour where the run has no frame within 2 h after it', async () => {
    const row = await rows();
    // An hour before the first frame reads it; three hours before, after the last, and on another day read nothing.
    expect(modelHour(row, '2026-12-01T07:00:00Z')?.frame.id).toBe('f000');
    for (const at of ['2026-12-01T05:00:00Z', '2026-12-01T19:00:00Z', '2026-12-03T12:00:00Z']) expect(modelHour(row, at)).toBeNull();
  });

  it('keeps hazard hours out of the peak and the strongest climb', async () => {
    const row = await rows();
    const hazard = modelHour(row, '2026-12-01T11:00:00Z')!;
    // The hazard hour holds the day's strongest climb, and its glyphs: it ranks nothing.
    expect(hazard.card.stars?.status).toBe('hazard');
    expect(hazard.card.climbMps).toBeGreaterThan(modelHour(row, '2026-12-01T12:00:00Z')!.card.climbMps!);
    expect(hazard.flyableClimbMps).toBeNull();
    // The peak is the best flying hour (09:00–18:00 local) outside the 11:00 UTC hazard: 15:00 UTC.
    expect(row.days['2026-12-01']?.hour?.frame.validTime).toBe('2026-12-01T15:00:00.000Z');
    expect(strongestClimb([hazard.flyableClimbMps, modelHour(row, '2026-12-01T12:00:00Z')!.flyableClimbMps])).toBeNull();
  });
});
