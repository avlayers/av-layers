import { describe, expect, it } from 'vitest';
import { frameStepMs } from '@av/client';
import { clockText, roundedClockMs } from './route-profile';
import {
  alongTrackMps, bearingDeg, cumulativeM, decodeRoute, encodeIntegers, encodeRoute, MAX_TURNPOINTS,
  pathBetween, planSamples, pointAlong, simplify, withRecent, distanceText, frameIntervals, nearestFrame,
  answers, distanceAt, etaAt, flightMs
} from './route-model';
import { distanceM } from '../map/mercator';

const HOUR = 3_600_000;
const frames = [0, 1, 2, 3, 4].map(h => ({ id: `f${h}`, validMs: h * HOUR }));

describe('route geometry', () => {
  it('measures great-circle distance and bearing', () => {
    expect(distanceM({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toBeCloseTo(111_195, -2);
    expect(bearingDeg({ lat: 0, lon: 0 }, { lat: 1, lon: 0 })).toBeCloseTo(0, 5);
    expect(bearingDeg({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toBeCloseTo(90, 5);
  });

  it('crosses ±180° the short way', () => {
    const points = [{ lat: -17, lon: 179.8 }, { lat: -17, lon: -179.8 }], cumulative = cumulativeM(points);
    expect(pointAlong(points, cumulative, cumulative[1]! / 4).lon).toBeCloseTo(179.9, 6);
    expect(pointAlong(points, cumulative, cumulative[1]! * 3 / 4).lon).toBeCloseTo(-179.9, 6);
    expect(pathBetween(points, cumulative, 0, cumulative[1]!).map(([lon]) => lon)).toEqual([179.8, 180.2]);
  });

  it('finds the point and leg a distance along the route', () => {
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }, { lat: 1, lon: 1 }], cumulative = cumulativeM(points);
    expect(cumulative[0]).toBe(0);
    const mid = pointAlong(points, cumulative, cumulative[1]! / 2);
    expect(mid.leg).toBe(0);
    expect(mid.lon).toBeCloseTo(0.5, 3);
    expect(pointAlong(points, cumulative, cumulative[2]! + 1000)).toMatchObject({ lat: 1, lon: 1, leg: 1 });
  });

  it('cuts the line between two distances, through the turnpoints', () => {
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }, { lat: 1, lon: 1 }], cumulative = cumulativeM(points);
    const path = pathBetween(points, cumulative, cumulative[1]! / 2, cumulative[1]! + cumulative[1]! / 2);
    expect(path).toHaveLength(3);
    expect(path[1]).toEqual([1, 0]);
    expect(path[0]![0]).toBeCloseTo(0.5, 3);
    expect(pathBetween(points, cumulative, 0, 1000)).toHaveLength(2);
  });

  it('keeps the corners of a drawn stroke', () => {
    const stroke = [[0, 0], [5, 1], [10, 0], [10, 5], [10, 10]] as const;
    expect(simplify(stroke, 2)).toEqual([[0, 0], [10, 0], [10, 10]]);
    // An out-and-return keeps its far end: 0 → 300 → 50 px is no 50 px one-way line.
    expect(simplify([[0, 0], [100, 0], [200, 0], [300, 0], [200, 0], [100, 0], [50, 0]], 15)).toEqual([[0, 0], [300, 0], [50, 0]]);
  });

  it('signs the wind along the course: a tailwind is positive', () => {
    expect(alongTrackMps(10, 180, 0)).toBeCloseTo(10);
    expect(alongTrackMps(10, 0, 0)).toBeCloseTo(-10);
    expect(alongTrackMps(10, 90, 0)).toBeCloseTo(0);
  });
});

describe('route samples', () => {
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.9 }]; // About 100 km.

  it('reads each sample at its still-air arrival hour', () => {
    const samples = planSamples(points, { startMs: 0, speedMps: 20 / 3.6, minSpacingM: 1000, perFrame: 8, frames });
    expect(samples.length).toBeLessThanOrEqual(8 * 6);
    expect(samples[0]).toMatchObject({ atM: 0, frame: 'f0', leg: 0 });
    const last = samples.at(-1)!;
    expect(last.etaMs).toBeCloseTo((last.atM / (20 / 3.6)) * 1000);
    expect(last.frame).toBeNull(); // Five hours at 20 km/h: an hour past the last frame.
    expect(samples.find(s => s.etaMs > 3.6 * HOUR && s.etaMs < 4.4 * HOUR)?.frame).toBe('f4');
  });

  it('spaces samples no closer than the grid allows', () => {
    const samples = planSamples(points, { startMs: 0, speedMps: 100, minSpacingM: 20_000, perFrame: 32, frames });
    expect(samples).toHaveLength(6);
  });

  it('reads the middle of a leg the spacing steps over, and interior turnpoints, in order along the route', () => {
    // A closed triangle of about 100 km on a 55 km spacing: the even samples fall on the start twice.
    const triangle = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.3 }, { lat: 0.26, lon: 0.15 }, { lat: 0, lon: 0 }], along = cumulativeM(triangle);
    const samples = planSamples(triangle, { startMs: 0, speedMps: 20 / 3.6, minSpacingM: 55_000, perFrame: 32, frames });
    expect(samples.map(s => s.atM)).toEqual([0, along[1]! / 2, along[1]!, (along[1]! + along[2]!) / 2, along[2]!, (along[2]! + along[3]!) / 2, along[3]!]);
    expect(samples.map(s => s.leg)).toEqual([0, 0, 0, 1, 1, 2, 2]);
    // A leg shorter than half the spacing adds no middle, while its interior turnpoint stays sampled.
    expect(planSamples([{ lat: 0, lon: 0 }, { lat: 0, lon: 0.3 }, { lat: 0, lon: 0.31 }], { startMs: 0, speedMps: 20 / 3.6, minSpacingM: 55_000, perFrame: 32, frames })).toHaveLength(4);
    expect(planSamples(triangle, { startMs: 0, speedMps: 20 / 3.6, minSpacingM: 5_000, perFrame: 32, frames })).toHaveLength(Math.floor(along[3]! / 5_000) + 3);
  });

  it('includes interior turnpoints deduplicated within 50 m and bounded by MAX_TURNPOINTS', () => {
    // 2-leg 119.979 km out-and-return: 20 even intervals straddle the 59.99 km turnpoint by ±3.16 km, so the turnpoint joins.
    const outAndReturn = [{ lat: 40.3, lon: 44.7 }, { lat: 40.8395, lon: 44.7 }, { lat: 40.3, lon: 44.7 }];
    const along = cumulativeM(outAndReturn);
    const samples = planSamples(outAndReturn, { startMs: 0, speedMps: 20 / 3.6, minSpacingM: 6000, perFrame: 32, frames });
    expect(samples.some(s => s.atM === along[1]! && s.lat === 40.8395 && s.lon === 44.7)).toBe(true);
    expect(samples).toHaveLength(21); // 20 even samples + 1 interior turnpoint.

    // When an even sample falls within 50 m of an interior turnpoint, keep one sample at the exact turnpoint (no duplicate).
    const nearEven = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.5002 }, { lat: 0, lon: 1 }];
    const nearAlong = cumulativeM(nearEven);
    const deduped = planSamples(nearEven, { startMs: 0, speedMps: 20 / 3.6, minSpacingM: nearAlong[2]! / 4, perFrame: 32, frames });
    expect(deduped).toHaveLength(5);
    expect(deduped[2]!.atM).toBe(nearAlong[1]!);

    // Turnpoints within 50 m of start, goal, or a preceding turnpoint do not produce zero/sub-50 m spans.
    const crowded = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.0001 }, { lat: 0, lon: 0.5 }, { lat: 0, lon: 0.5001 }, { lat: 0, lon: 0.9999 }, { lat: 0, lon: 1 }];
    const clean = planSamples(crowded, { startMs: 0, speedMps: 20 / 3.6, minSpacingM: 50_000, perFrame: 32, frames });
    for (let i = 1; i < clean.length; i++) expect(clean[i]!.atM - clean[i - 1]!.atM).toBeGreaterThan(50);

    // Extra interior turnpoints beyond MAX_TURNPOINTS are bounded.
    const overMax = Array.from({ length: MAX_TURNPOINTS + 10 }, (_, i) => ({ lat: 0, lon: i * 0.01 }));
    const overAlong = cumulativeM(overMax);
    const bounded = planSamples(overMax, { startMs: 0, speedMps: 100, minSpacingM: 100_000, perFrame: 32, frames });
    // Even samples = [0, length] (2) + at most MAX_TURNPOINTS - 2 interior turnpoints = MAX_TURNPOINTS.
    expect(bounded).toHaveLength(MAX_TURNPOINTS);
    expect(bounded.some(s => s.atM === overAlong[MAX_TURNPOINTS - 2]!)).toBe(true);
    expect(bounded.some(s => s.atM === overAlong[MAX_TURNPOINTS - 1]!)).toBe(false);
  });
});

describe('route encoding', () => {
  it('writes Google polylines', () => {
    expect(encodeRoute([{ lat: 38.5, lon: -120.2 }, { lat: 40.7, lon: -120.95 }, { lat: 43.252, lon: -126.453 }])).toBe('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  });

  it('round-trips a route', () => {
    const points = [{ lat: -44.78412, lon: 168.25301 }, { lat: -44.9, lon: 168.6 }, { lat: -45.01, lon: 168.1 }];
    expect(decodeRoute(encodeRoute(points))).toEqual(points);
  });

  it('rejects malformed, short, long and out-of-range routes', () => {
    expect(decodeRoute('')).toBeNull();
    expect(decodeRoute('_p~iF~ps|U')).toBeNull(); // One point.
    expect(decodeRoute('_p~iF~ps|U_ulL')).toBeNull(); // Odd count.
    expect(decodeRoute('_p~iF~ps|U_ulLnnq')).toBeNull(); // Cut mid-number.
    expect(decodeRoute('ab cd')).toBeNull();
    const many = Array.from({ length: MAX_TURNPOINTS + 1 }, (_, i) => ({ lat: i / 100, lon: 0 }));
    expect(decodeRoute(encodeRoute(many))).toBeNull();
    expect(decodeRoute(encodeRoute([{ lat: 91, lon: 0 }, { lat: 91, lon: 1 }]))).toBeNull();
    expect(decodeRoute(encodeRoute([{ lat: 0, lon: 0 }, { lat: 0, lon: 4.6 }]))).toBeNull(); // Past 500 km.
  });

  it('writes plain signed integers for XCTrack', () => {
    expect(encodeIntegers([0, 1, -1, 400])).toBe('?A@_X');
  });
});

describe('withRecent', () => {
  it('puts the newest first with its time, drops repeats and keeps five', () => {
    expect(withRecent(['a', 'b 5', 'c'], 'b', 9)).toEqual(['b 9', 'a', 'c']);
    expect(withRecent(['a', 'b', 'c', 'd', 'e'], 'f', 1)).toEqual(['f 1', 'a', 'b', 'c', 'd']);
  });
});

describe('distanceText and nearestFrame', () => {
  it('shows one decimal under 100 and whole above, in the chosen units', () => {
    expect(distanceText(54_800, 'metric')).toBe('54.8 km');
    expect(distanceText(154_800, 'metric')).toBe('155 km');
    expect(distanceText(16_093.44, 'imperial')).toBe('10.0 mi');
  });
  it('picks the frame nearest a time, or none past the run', () => {
    const frames = [{ id: 'a', validMs: 0 }, { id: 'b', validMs: 3_600_000 }];
    expect(nearestFrame(frames, 2_000_000)).toBe('b');
    expect(nearestFrame(frames, 1_000_000)).toBe('a');
    expect(nearestFrame(frames, 9_000_000)).toBeNull();
  });
});

describe('ground speed and ETAs', () => {
  it('flies each leg at its own ground speed', () => {
    // 1 km at 10 m/s then 1 km at 5 m/s.
    expect(flightMs([0, 1000, 2000], 1500, 10, [10, 5])).toBe(200_000);
    expect(flightMs([0, 1000, 2000], 1500, 10)).toBe(150_000);
  });

  it('integrates per-span travel times across wind-span boundaries', () => {
    // 40 km split-wind leg at 20 km/h airspeed: 10 km/h ground speed first 20 km, 30 km/h second 20 km.
    const spans = [
      { startM: 0, endM: 20_000, speedMps: 10 / 3.6 },
      { startM: 20_000, endM: 40_000, speedMps: 30 / 3.6 }
    ];
    expect(flightMs([0, 40_000], 0, 20 / 3.6, [15 / 3.6], spans)).toBe(0);
    expect(flightMs([0, 40_000], 20_000, 20 / 3.6, [15 / 3.6], spans)).toBeCloseTo(120 * 60_000, 6);
    expect(flightMs([0, 40_000], 30_000, 20 / 3.6, [15 / 3.6], spans)).toBeCloseTo(140 * 60_000, 6);
    expect(flightMs([0, 40_000], 40_000, 20 / 3.6, [15 / 3.6], spans)).toBeCloseTo(160 * 60_000, 6);
    // A null-speed span stops progress past its start while keeping distances up to its start finite.
    const blocked = [{ startM: 0, endM: 20_000, speedMps: 10 }, { startM: 20_000, endM: 40_000, speedMps: null }];
    expect(flightMs([0, 40_000], 20_000, 10, undefined, blocked)).toBe(2_000_000);
    expect(flightMs([0, 40_000], 20_001, 10, undefined, blocked)).toBe(Infinity);
    // Gaps between explicit spans fall back to still-air speedMps.
    expect(flightMs([0, 3000], 3000, 10, undefined, [{ startM: 1000, endM: 2000, speedMps: 5 }])).toBe(400_000);
    // planSamples uses speedSpans for intermediate sample ETAs and frame selection.
    const DEG = 111_194.92664455873;
    const leg = [{ lat: 0, lon: 0 }, { lat: 0, lon: 40_000 / DEG }];
    const planned = planSamples(leg, { startMs: 0, speedMps: 20 / 3.6, minSpacingM: 5000, perFrame: 16, frames, legSpeedMps: [15 / 3.6], speedSpans: spans });
    const mid = planned.find(s => Math.abs(s.atM - 20_000) < 1)!;
    expect(mid.etaMs / 60_000).toBeCloseTo(120, 3);
    expect(mid.frame).toBe('f2');
  });

  it('never reaches past the start of a leg with no progress, nor falls back to still air there', () => {
    expect(flightMs([0, 1000, 2000], 1000, 10, [10, null])).toBe(100_000);
    expect(flightMs([0, 1000, 2000], 1500, 10, [10, null])).toBe(Infinity);
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }, { lat: 0, lon: 0.2 }];
    const frames = Array.from({ length: 6 }, (_, h) => ({ id: `f${h}`, validMs: h * 3_600_000 }));
    const samples = planSamples(points, { startMs: 0, speedMps: 10, minSpacingM: 1000, perFrame: 32, frames, legSpeedMps: [10, null] });
    const blocked = samples.filter(sample => sample.atM > 11_200);
    expect(blocked.length).toBeGreaterThan(0);
    expect(blocked.every(sample => sample.frame === null && sample.etaMs === Infinity)).toBe(true);
    expect(samples.filter(sample => sample.atM < 11_100).every(sample => sample.frame !== null && Number.isFinite(sample.etaMs))).toBe(true);
  });

  it('maps distance to time and back between samples', () => {
    const samples = [0, 1000, 2000].map((atM, i) => ({ atM, lat: 0, lon: 0, leg: 0, etaMs: i * 100_000, frame: 'f0' }));
    expect(etaAt(samples, 1500)).toBe(150_000);
    expect(distanceAt(samples, 50_000)).toBe(500);
    expect(distanceAt(samples, 300_000)).toBeNull();
  });

  it('gives no time or place past where the pilot stops progressing', () => {
    const samples = [0, 1000, 2000, 3000].map((atM, i) => ({ atM, lat: 0, lon: 0, leg: 0, etaMs: i < 2 ? i * 100_000 : Infinity, frame: i < 2 ? 'f0' : null }));
    expect(etaAt(samples, 500)).toBe(50_000);
    expect(etaAt(samples, 1000)).toBe(100_000);
    expect(etaAt(samples, 1500)).toBeNull();
    expect(etaAt(samples, 2500)).toBeNull();
    expect(distanceAt(samples, 50_000)).toBe(500);
    expect(distanceAt(samples, 150_000)).toBeNull();
    expect(distanceAt(samples, 1e15)).toBeNull();
  });
});

describe('answers', () => {
  it('holds a read current only for the route, start, speed and build on screen', () => {
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }], read = { points, startMs: 0, speedMps: 5, buildId: 'b1' };
    expect(answers(read, { ...read })).toBe(true);
    expect(answers(read, { ...read, points: [...points] })).toBe(false);
    expect(answers(read, { ...read, startMs: 3_600_000 })).toBe(false);
    expect(answers(read, { ...read, speedMps: 25 / 3.6 })).toBe(false);
    expect(answers(read, { ...read, buildId: 'b2' })).toBe(false);
  });
});

it('leads an arrival on a later local day with its weekday and rounds to the nearest minute', () => {
  // 1 Jan 1970 was a Thursday; Auckland is 12 h ahead of UTC then.
  const start = 3 * 3_600_000, next = start + 22 * 3_600_000;
  expect([clockText(start + 3_600_000, 'UTC', start), clockText(next, 'UTC', start), clockText(next, 'Pacific/Auckland', start), clockText(Infinity, 'UTC', start)])
    .toEqual(['04:00', 'Fri 01:00', 'Fri 13:00', '—']);
  // Nearest-minute rounding matches Glide's duration (e.g. 2.7 km at 36 km/h = 4m30s -> +5 min).
  expect(clockText(start + 270_000, 'UTC', start)).toBe('03:05');
  expect(clockText(start + 269_000, 'UTC', start)).toBe('03:04');
  const late = Date.parse('2026-12-22T23:40:00Z');
  expect(clockText(late, 'UTC', late, true)).toBe('Wed ≈00h');
  expect(roundedClockMs(late, true)).toBe(Date.parse('2026-12-23T00:00:00Z'));
});

it('leaves interior gaps and pre-run arrivals without weather', () => {
  const frames = [{ id: 'a', validMs: 3_600_000 }, { id: 'b', validMs: 7_200_000 }, { id: 'c', validMs: 18_000_000 }];
  for (const ms of [0, 10_800_000, 14_400_000, 21_600_000, Infinity]) expect(nearestFrame(frames, ms)).toBeNull();
  expect(nearestFrame(frames, 5_400_000)).toBe('a');
});

describe('scheduled 3-hourly tail frames (builds from before hourly maps)', () => {
  const cycle = '2026-07-10T00:00:00.000Z', cycleMs = Date.parse(cycle);
  const buildSchedule = (model: string, hourlyThrough: number, endHour: number) => {
    const manifest = { model, cycle, frames: [] };
    const hours: number[] = [];
    for (let h = 1; h <= hourlyThrough; h++) hours.push(h);
    for (let h = hourlyThrough + 3; h <= endHour; h += 3) hours.push(h);
    return hours.map(h => {
      const validMs = cycleMs + h * HOUR;
      const validTime = new Date(validMs).toISOString();
      const intervalStart = new Date(validMs - HOUR).toISOString();
      return { id: `f${String(h).padStart(3, '0')}`, validMs, stepMs: frameStepMs(manifest, { validTime, intervalStart, intervalEnd: validTime }) };
    });
  };

  it('matches 37/37 route samples across scheduled 3-hourly Day 2-3 frames for GFS, ICON-EU, HRDPS and ICON-NZ', () => {
    // 120 km at 20 km/h (6 h flight) with 36 intervals = 37 samples.
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 120_000 / 111_195 }];
    const cases: readonly { model: string; hourlyThrough: number; endHour: number; startHour: number }[] = [
      { model: 'gfs', hourlyThrough: 24, endHour: 72, startHour: 30 },
      { model: 'icon-eu', hourlyThrough: 24, endHour: 72, startHour: 30 },
      { model: 'hrdps', hourlyThrough: 24, endHour: 48, startHour: 30 },
      { model: 'icon', hourlyThrough: 48, endHour: 72, startHour: 54 }
    ];
    for (const { model, hourlyThrough, endHour, startHour } of cases) {
      const schedule = buildSchedule(model, hourlyThrough, endHour);
      const tailFrame = schedule.find(f => f.id === `f${String(startHour).padStart(3, '0')}`)!;
      expect(tailFrame.stepMs).toBe(3 * HOUR);
      const samples = planSamples(points, {
        startMs: cycleMs + startHour * HOUR, speedMps: 20 / 3.6, minSpacingM: 120_000 / 36, perFrame: 16, frames: schedule
      });
      expect(samples).toHaveLength(37);
      expect(samples.filter(s => s.frame !== null)).toHaveLength(37);
    }
    // Across the hourly -> 3-hourly boundary (f024 -> f027 on GFS): all 37 samples still match.
    const gfs = buildSchedule('gfs', 24, 72);
    const boundary = planSamples(points, {
      startMs: cycleMs + 24 * HOUR, speedMps: 20 / 3.6, minSpacingM: 120_000 / 36, perFrame: 16, frames: gfs
    });
    expect(boundary).toHaveLength(37);
    expect(boundary.filter(s => s.frame !== null)).toHaveLength(37);
  });

  it('steps a build hourly once it has a frame inside the legacy tail step, and keeps legacy builds 3-hourly', () => {
    const frame = (h: number) => {
      const validTime = new Date(cycleMs + h * HOUR).toISOString();
      return { validTime, intervalStart: new Date(cycleMs + (h - 1) * HOUR).toISOString(), intervalEnd: validTime };
    };
    const hourly = { model: 'gfs', cycle, frames: Array.from({ length: 72 }, (_, i) => frame(i + 1)) };
    const legacy = { model: 'gfs', cycle, frames: [...Array.from({ length: 24 }, (_, i) => frame(i + 1)), frame(27), frame(30)] };
    expect(frameStepMs(hourly, frame(30))).toBe(HOUR);
    expect(frameStepMs(hourly, frame(75))).toBe(3 * HOUR);
    expect(frameStepMs(legacy, frame(30))).toBe(3 * HOUR);
    expect(frameStepMs({ ...hourly, model: 'icon' }, frame(60))).toBe(HOUR);
  });

  it('still rejects genuine missing-frame gaps in a 3-hourly tail and honours frame intervals', () => {
    const gfs = buildSchedule('gfs', 24, 48).filter(frame => frame.id !== 'f033');
    // f030 -> f036 (f033 dropped): 33h is 3h from both, well outside ±90 min.
    expect(nearestFrame(gfs, cycleMs + 33 * HOUR)).toBeNull();
    expect(nearestFrame(gfs, cycleMs + 31.5 * HOUR)).toBe('f030');
    expect(nearestFrame(gfs, cycleMs + 34.5 * HOUR)).toBe('f036');
    // Past the last 3-hourly frame (>90 min after f048): null.
    expect(nearestFrame(gfs, cycleMs + 50 * HOUR)).toBeNull();
    // Explicit 3h intervalEnd - intervalStart on any model gives 3h step; hourly-only RRFS stays 1h.
    expect(frameStepMs({ model: 'custom', cycle, frames: [] }, { validTime: '2026-07-10T03:00:00Z', intervalStart: '2026-07-10T00:00:00Z', intervalEnd: '2026-07-10T03:00:00Z' })).toBe(3 * HOUR);
    expect(frameStepMs({ model: 'rrfs', cycle, frames: [] }, { validTime: '2026-07-11T12:00:00Z', intervalStart: '2026-07-11T11:00:00Z', intervalEnd: '2026-07-11T12:00:00Z' })).toBe(HOUR);
  });

  it('derives contiguous half-step frame support intervals matching nearestFrame across transitions and gaps', () => {
    const gfs = buildSchedule('gfs', 24, 36).filter(frame => frame.id !== 'f033');
    const intervals = frameIntervals(gfs);
    const f23 = intervals.find(iv => iv.id === 'f023')!;
    const f24 = intervals.find(iv => iv.id === 'f024')!;
    const f27 = intervals.find(iv => iv.id === 'f027')!;
    const f30 = intervals.find(iv => iv.id === 'f030')!;
    const f36 = intervals.find(iv => iv.id === 'f036')!;
    // Hourly f023 ends at 23.5h; transition frame f024 spans [23.5h, 25.5h]; 3-hourly f027 spans [25.5h, 28.5h].
    expect(f23.endMs).toBe(cycleMs + 23.5 * HOUR);
    expect(f24.startMs).toBe(cycleMs + 23.5 * HOUR);
    expect(f24.endMs).toBe(cycleMs + 25.5 * HOUR);
    expect(f27.startMs).toBe(cycleMs + 25.5 * HOUR);
    expect(f27.endMs).toBe(cycleMs + 28.5 * HOUR);
    // Dropped f033 leaves a gap between f030 (ends 31.5h) and f036 (starts 34.5h).
    expect(f30.endMs).toBe(cycleMs + 31.5 * HOUR);
    expect(f36.startMs).toBe(cycleMs + 34.5 * HOUR);
    for (const iv of intervals) {
      const mid = (iv.startMs + iv.endMs) / 2;
      expect(nearestFrame(gfs, mid)).toBe(iv.id);
    }
  });

  it('resolves etaAt and distanceAt up to a mid-leg wind cutoff', () => {
    const samples = [
      { atM: 0, lat: 0, lon: 0, leg: 0, etaMs: 1_000_000, frame: 'f0' },
      { atM: 40_000, lat: 0, lon: 0.36, leg: 0, etaMs: 5_000_000, frame: 'f1' },
      { atM: 60_000, lat: 0, lon: 0.54, leg: 0, etaMs: Infinity, frame: null }
    ];
    const spans = [
      { startM: 0, endM: 40_000, speedMps: 10 },
      { startM: 40_000, endM: 50_000, speedMps: 10 },
      { startM: 50_000, endM: 60_000, speedMps: null }
    ];
    expect(etaAt(samples, 46_000, spans, 1_000_000, 50_000)).toBe(5_600_000);
    expect(etaAt(samples, 50_000, spans, 1_000_000, 50_000)).toBeNull();
    expect(distanceAt(samples, 5_600_000, spans, 1_000_000)).toBe(46_000);
    expect(distanceAt(samples, 6_100_000, spans, 1_000_000)).toBeNull();
  });
});
