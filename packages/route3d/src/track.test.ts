import { describe, expect, it } from 'vitest';
import type { Route3DSample } from './contract.ts';
import { buildFlightTrack, elapsedForMetres, interpolateTrackByTime } from './track.ts';

const START_MS = Date.UTC(2026, 6, 1, 10);
/** 0.09° of latitude is about 10 km. */
const LAT_PER_M = 0.09 / 10_000;

/** A northbound station `metres` from launch, flown at 10 m/s. */
function sample(metres: number, wind: readonly [number, number] = [0, 0]): Route3DSample {
  return {
    lat: 46 + metres * LAT_PER_M,
    lon: 8,
    metres,
    timeMs: START_MS + metres * 100,
    groundM: 600,
    altM: 1500,
    topM: 2200,
    lclM: 2400,
    climbMps: 2,
    windU: wind[0],
    windV: wind[1],
    gustMps: 0,
    waveW: 0,
    cloudLow: 0,
    cloudMid: 0,
    cloudHigh: 0,
    cloudTotal: 0,
    cape: 0,
    precipRate: 0,
    stormLevel: 0,
    fogTopM: null,
    visibilityM: null,
    tempC: null,
    dewpointC: null,
    verdict: 'ok'
  };
}
const samples = (wind?: readonly [number, number]) => [0, 2500, 5000, 7500, 10_000].map(m => sample(m, wind));
const SAWTOOTH: readonly (readonly [number, number])[] = [
  [0, 1000],
  [0, 1600],
  [5000, 1200],
  [5000, 1800],
  [10_000, 1300]
];

describe('buildFlightTrack', () => {
  it('crabs into a crosswind', () => {
    const glideHeading = (wind: readonly [number, number]) =>
      buildFlightTrack(samples(wind), 10_000).points.find(p => p.phase === 'glide')!.headingDeg;
    // Northbound with wind towards the east: nose points west of north.
    expect(glideHeading([5, 0])).toBeGreaterThan(300);
    expect(glideHeading([5, 0])).toBeLessThan(360);
    expect(glideHeading([-5, 0])).toBeGreaterThan(0);
    expect(glideHeading([-5, 0])).toBeLessThan(60);
  });

  it('follows the sawtooth: climbs in thermals, sinks on glides', () => {
    const track = buildFlightTrack(samples(), 10_000, 0, SAWTOOTH);
    expect(track.thermals.map(t => t.metres)).toEqual([0, 5000]);
    const phases = new Set(track.points.map(p => p.phase));
    expect(phases).toContain('thermal');
    expect(phases).toContain('glide');
    for (const [i, p] of track.points.entries()) {
      const next = track.points[i + 1];
      if (!next || next.phase !== p.phase) continue;
      if (p.phase === 'thermal') expect(next.altM).toBeGreaterThanOrEqual(p.altM);
      if (p.phase === 'glide') expect(next.altM).toBeLessThanOrEqual(p.altM);
    }
    expect(track.points.at(-1)!.metres).toBe(10_000);
  });
});

describe('track time and distance', () => {
  const tracks = [buildFlightTrack(samples(), 10_000, 0, SAWTOOTH), buildFlightTrack(samples([3, 2]), 10_000)];

  it.each(tracks)('keeps elapsed time increasing with distance', track => {
    const times = Array.from({ length: 41 }, (_, i) => elapsedForMetres(track, i * 250));
    for (let i = 1; i < times.length; i++) expect(times[i]!).toBeGreaterThanOrEqual(times[i - 1]!);
    expect(times[0]).toBe(0);
    expect(times.at(-1)).toBe(track.points.at(-1)!.elapsedS);
  });

  it.each(tracks)('lands on the asked distance', track => {
    for (const metres of [1200, 3700, 6100, 9400]) {
      expect(interpolateTrackByTime(track, elapsedForMetres(track, metres)).metres).toBeCloseTo(metres, 0);
    }
  });

  it.each(tracks)('moves forward in time and distance', track => {
    const step = track.totalDurationS / 50;
    const points = Array.from({ length: 51 }, (_, i) => interpolateTrackByTime(track, i * step));
    for (let i = 1; i < points.length; i++) {
      expect(points[i]!.timeMs).toBeGreaterThanOrEqual(points[i - 1]!.timeMs - 1e-3);
      expect(points[i]!.metres).toBeGreaterThanOrEqual(points[i - 1]!.metres - 1e-6);
    }
  });
});
