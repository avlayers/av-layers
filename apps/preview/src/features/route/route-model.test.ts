import { describe, expect, it } from 'vitest';
import {
  alongTrackMps, bearingDeg, cumulativeM, decodeRoute, distanceM, encodeIntegers, encodeRoute, MAX_TURNPOINTS,
  pathBetween, planSamples, pointAlong, sampleRequests, simplify, withRecent, distanceText, nearestFrame,
  distanceAt, etaAt, flightMs, groundSpeedMps
} from './route-model';

const HOUR = 3_600_000;
const frames = [0, 1, 2, 3, 4].map(h => ({ id: `f${h}`, validMs: h * HOUR }));

describe('route geometry', () => {
  it('measures great-circle distance and bearing', () => {
    expect(distanceM({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toBeCloseTo(111_195, -2);
    expect(bearingDeg({ lat: 0, lon: 0 }, { lat: 1, lon: 0 })).toBeCloseTo(0, 5);
    expect(bearingDeg({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toBeCloseTo(90, 5);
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

  it('drops samples past the run', () => {
    const samples = planSamples(points, { startMs: 0, speedMps: 2, minSpacingM: 1000, perFrame: 4, frames });
    expect(samples.at(-1)!.frame).toBeNull();
  });

  it('spaces samples no closer than the grid allows', () => {
    const samples = planSamples(points, { startMs: 0, speedMps: 100, minSpacingM: 20_000, perFrame: 32, frames });
    expect(samples).toHaveLength(6);
  });

  it('groups requests by frame within the point budget', () => {
    const samples = planSamples(points, { startMs: 0, speedMps: 20 / 3.6, minSpacingM: 1000, perFrame: 8, frames });
    const requests = sampleRequests(samples, 3);
    expect(requests.every(r => r.indices.length <= 3)).toBe(true);
    expect(requests.flatMap(r => r.indices).sort((a, b) => a - b)).toEqual(samples.flatMap((s, i) => s.frame ? [i] : []));
    for (const request of requests) expect(request.indices.every(i => samples[i]!.frame === request.frame)).toBe(true);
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
  it('flies each leg at its ground speed, never below the floor', () => {
    expect(groundSpeedMps(10, 3)).toBe(13);
    expect(groundSpeedMps(10, -20)).toBe(3.5);
    expect(groundSpeedMps(10, null)).toBe(10);
    // 1 km at 10 m/s then 1 km at 5 m/s.
    expect(flightMs([0, 1000, 2000], 1500, 10, [10, 5])).toBe(200_000);
    expect(flightMs([0, 1000, 2000], 1500, 10)).toBe(150_000);
  });

  it('maps distance to time and back between samples', () => {
    const samples = [0, 1000, 2000].map((atM, i) => ({ atM, lat: 0, lon: 0, leg: 0, etaMs: i * 100_000, frame: 'f0' }));
    expect(etaAt(samples, 1500)).toBe(150_000);
    expect(distanceAt(samples, 50_000)).toBe(500);
    expect(distanceAt(samples, 300_000)).toBeNull();
  });
});
