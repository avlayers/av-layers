import { describe, expect, it } from 'vitest';
import { clockText } from './route-profile';
import {
  alongTrackMps, bearingDeg, cumulativeM, decodeRoute, encodeIntegers, encodeRoute, MAX_TURNPOINTS,
  pathBetween, planSamples, pointAlong, simplify, withRecent, distanceText, nearestFrame,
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

  it('reads the middle of a leg the spacing steps over, in order along the route', () => {
    // A closed triangle of about 100 km on a 55 km spacing: the even samples fall on the start twice.
    const triangle = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.3 }, { lat: 0.26, lon: 0.15 }, { lat: 0, lon: 0 }], along = cumulativeM(triangle);
    const samples = planSamples(triangle, { startMs: 0, speedMps: 20 / 3.6, minSpacingM: 55_000, perFrame: 32, frames });
    expect(samples.map(s => s.atM)).toEqual([0, along[1]! / 2, (along[1]! + along[2]!) / 2, (along[2]! + along[3]!) / 2, along[3]!]);
    expect(samples.map(s => s.leg)).toEqual([0, 0, 1, 2, 2]);
    // A leg shorter than half the spacing adds nothing; a fine spacing adds nothing either.
    expect(planSamples([{ lat: 0, lon: 0 }, { lat: 0, lon: 0.3 }, { lat: 0, lon: 0.31 }], { startMs: 0, speedMps: 20 / 3.6, minSpacingM: 55_000, perFrame: 32, frames })).toHaveLength(3);
    expect(planSamples(triangle, { startMs: 0, speedMps: 20 / 3.6, minSpacingM: 5_000, perFrame: 32, frames })).toHaveLength(Math.floor(along[3]! / 5_000) + 1);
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

  it('never reaches past the start of a leg with no progress, nor falls back to still air there', () => {
    expect(flightMs([0, 1000, 2000], 1000, 10, [10, null])).toBe(100_000);
    expect(flightMs([0, 1000, 2000], 1500, 10, [10, null])).toBe(Infinity);
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }, { lat: 0, lon: 0.2 }];
    const frames = Array.from({ length: 6 }, (_, h) => ({ id: `f${h}`, validMs: h * 3_600_000 }));
    const samples = planSamples(points, { startMs: 0, speedMps: 10, minSpacingM: 1000, perFrame: 32, frames, legSpeedMps: [10, null] });
    const stalled = samples.filter(sample => sample.atM > 11_200);
    expect(stalled.length).toBeGreaterThan(0);
    expect(stalled.every(sample => sample.frame === null && sample.etaMs === Infinity)).toBe(true);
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

it('leads an arrival on a later local day with its weekday', () => {
  // 1 Jan 1970 was a Thursday; Auckland is 12 h ahead of UTC then.
  const start = 3 * 3_600_000, next = start + 22 * 3_600_000;
  expect([clockText(start + 3_600_000, 'UTC', start), clockText(next, 'UTC', start), clockText(next, 'Pacific/Auckland', start), clockText(Infinity, 'UTC', start)])
    .toEqual(['04:00', 'Fri 01:00', 'Fri 13:00', '—']);
});

it('leaves interior gaps and pre-run arrivals without weather', () => {
  const frames = [{ id: 'a', validMs: 3_600_000 }, { id: 'b', validMs: 7_200_000 }, { id: 'c', validMs: 18_000_000 }];
  for (const ms of [0, 10_800_000, 14_400_000, 21_600_000, Infinity]) expect(nearestFrame(frames, ms)).toBeNull();
  expect(nearestFrame(frames, 5_400_000)).toBe('a');
});
