import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { MARGINAL_CLIMB_MPS } from '@av/contracts/units';
import { WEATHER_DISPLAY } from '@av/contracts/weather';
import { liftColorHexFor, windLabel } from './badges.ts';
import { dataKey, DEFAULT_ROUTE3D_THEME, type Route3DData, type Route3DSample } from './contract.ts';
import {
  buildFlightTrack,
  elapsedForMetres,
  hasLightning,
  interpolateSample,
  interpolateTrackByTime,
  isWet,
  sampleWindAtAltitude,
  glideRatioOf,
  playEndS,
  speedsAt
} from './track.ts';
import { pointTelemetry, reportChanges } from './telemetry.ts';
import { buildRouteWindArrows } from './wind-field.ts';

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
    lowBaseM: 2100,
    climbMps: 2,
    windU: wind[0],
    windV: wind[1],
    waveW: 0,
    cloudLow: 0,
    cloudMid: 0,
    cloudHigh: 0,
    cape: 0,
    precipRate: 0,
    stormLevel: 0,
    fogTopM: null,
    visibilityM: null,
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

describe('the planner flies it', () => {
  // The planner flies 10 m/s over the first 5 km and 5 m/s over the rest: 5 km at 500 s, the goal at 1500 s.
  const plannedAt = (metres: number) => (metres <= 5000 ? metres / 10 : 500 + (metres - 5000) / 5);
  const planned = samples().map(s => ({ ...s, timeMs: START_MS + plannedAt(s.metres) * 1000, speedMps: s.metres < 5000 ? 10 : 5 }));
  const route = buildFlightTrack(planned, 10_000, 0, SAWTOOTH);
  const at = (metres: number) => interpolateTrackByTime(route, elapsedForMetres(route, metres));

  it("keeps the planner's clock and pace on glides, and holds the clock while the wing climbs", () => {
    for (const metres of [2500, 7500, 10_000]) expect((at(metres).timeMs - START_MS) / 1000).toBeCloseTo(plannedAt(metres), 0);
    const climb = route.points.filter(p => p.phase === 'thermal' && p.metres === 5000);
    expect(new Set(climb.map(p => p.timeMs))).toEqual(new Set([START_MS + 500_000]));
    // Twice as long over the slower 2.5 km.
    expect(at(9500).elapsedS - at(7000).elapsedS).toBeCloseTo(2 * (at(3500).elapsedS - at(1000).elapsedS), 0);
  });

  it('crabs fully into a crosswind and has no ground speed where the planner makes none', () => {
    const glide = (wind: readonly [number, number], airspeed = 10) =>
      buildFlightTrack(samples(wind), 10_000, 0, undefined, airspeed).points.find(p => p.phase === 'glide')!;
    // Northbound, 9 m/s from the west at 10 m/s airspeed: about 64° west of north, at √19 m/s.
    expect(glide([9, 0]).headingDeg).toBeCloseTo(360 - 64.2, 0);
    expect(glide([9, 0]).wingMps).toBeCloseTo(Math.sqrt(19), 3);
    expect(glide([10, 0]).wingMps).toBeNull();
    expect(glide([0, -9.5]).wingMps).toBeNull();
    expect(glideRatioOf({ phase: 'glide', varioMps: -1 }, null, 1.25, false)).toBeNull();
  });

  it('turns back where the planner stops making progress, also at launch', () => {
    expect(interpolateTrackByTime(route, playEndS(route, 6000)).metres).toBeCloseTo(6000, 0);
    expect(playEndS(route, null)).toBe(route.totalDurationS);
    expect(playEndS(route, 0)).toBe(0);
  });

  it('climbs out for the whole dwell and sets off at the first time, the clock never stepping back', () => {
    const dwelt = buildFlightTrack(planned, 10_000, 900, SAWTOOTH);
    expect(dwelt.points[0]!.timeMs).toBe(START_MS - 900_000);
    expect(dwelt.points.findLast(p => p.phase === 'dwell')!.elapsedS).toBeGreaterThan(880);
    for (const [i, p] of dwelt.points.entries()) if (i) expect(p.timeMs).toBeGreaterThanOrEqual(dwelt.points[i - 1]!.timeMs);
  });

  it("reads the planner's ground speed, the wing's without one, and none past the stall", () => {
    const point = { metres: 4000, sample: planned[1]!, wingMps: 9 };
    expect(speedsAt(point, { reachM: null })).toEqual({ groundMps: 10, wingMps: 9 });
    expect(speedsAt({ ...point, sample: sample(4000) }, { reachM: null })).toEqual({ groundMps: 9, wingMps: 9 });
    expect(speedsAt(point, { reachM: null, airspeedMps: 11, planAirspeedMps: 10 }).wingMps).toBe(11);
    expect(speedsAt(point, { reachM: 3000 })).toEqual({ groundMps: 0, wingMps: null });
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

const THEME = { ...DEFAULT_ROUTE3D_THEME, heightTiles: 'https://tiles.example/{z}/{x}/{y}.webp', imagery: null };
const known: Route3DSample = {
  lat: 46,
  lon: 8,
  metres: 0,
  timeMs: 0,
  groundM: 800,
  altM: 1800,
  topM: 2000,
  lclM: 2400,
  lowBaseM: 2100,
  climbMps: 2,
  windU: 4,
  windV: 0,
  waveW: 0,
  cloudLow: 0.4,
  cloudMid: 0.2,
  cloudHigh: 0.1,
  cape: 300,
  precipRate: 0,
  stormLevel: 0,
  fogTopM: null,
  visibilityM: 20_000,
  verdict: 'ok'
};
const gap: Route3DSample = {
  ...known,
  metres: 1000,
  topM: null,
  lclM: null,
  lowBaseM: 2100,
  climbMps: null,
  windU: null,
  windV: null,
  cloudLow: null,
  cloudMid: null,
  cloudHigh: null,
  cape: null,
  precipRate: null,
  stormLevel: null,
  visibilityM: null
};

const data = (samples: readonly Route3DSample[]): Route3DData => ({
  mode: 'route',
  routeKey: 'r',
  totalMetres: 1000,
  startMs: 0,
  endMs: 1,
  format: { key: 'm', wind: String, gust: String, top: String, windColour: () => '#fff' },
  turnpoints: [],
  samples,
  airspace: [],
  landmarks: [],
  anchors: [],
  theme: THEME,
  layers: { clouds: true, rain: true, wind: true, airspace: true, ribbon: true, labels: true }
});

describe('interpolateSample', () => {
  it('blends known values and keeps the nearer station where one is missing', () => {
    const both = interpolateSample([known, { ...known, metres: 1000, topM: 3000 }], 250);
    expect(both.topM).toBe(2250);
    const nearKnown = interpolateSample([known, gap], 400);
    expect(nearKnown).toMatchObject({ topM: 2000, climbMps: 2, windU: 4, cloudLow: 0.4, cape: 300 });
    const nearGap = interpolateSample([known, gap], 600);
    expect(nearGap).toMatchObject({ topM: null, lclM: null, climbMps: null, windU: null, cloudLow: null, precipRate: null });
    expect(sampleWindAtAltitude(nearGap, 1500)).toBeNull();
  });

  it('skips wind aloft where a height has none', () => {
    const aloft = { ...known, windAtAlt: (altM: number) => (altM < 3000 ? ([2, 2] as const) : null) };
    expect(sampleWindAtAltitude(aloft, 2000)).toEqual([2, 2]);
    expect(sampleWindAtAltitude(aloft, 3500)).toBeNull();
  });

  it('takes the nearer storm level', () => {
    const storm = { ...known, metres: 1000, stormLevel: 3 };
    expect(interpolateSample([known, storm], 400).stormLevel).toBe(0);
    expect(interpolateSample([known, storm], 600).stormLevel).toBe(3);
  });
});

describe('weather gates', () => {
  it('rains above the apps rain minimum only', () => {
    expect(isWet({ ...known, precipRate: WEATHER_DISPLAY.rainMinMmH })).toBe(false);
    expect(isWet({ ...known, precipRate: WEATHER_DISPLAY.rainMinMmH + 0.01 })).toBe(true);
    expect(isWet(gap)).toBe(false);
  });

  it('draws lightning from the storm level alone', () => {
    expect(hasLightning({ ...known, cape: 3000, stormLevel: 0 })).toBe(false);
    expect(hasLightning({ ...known, stormLevel: 1 })).toBe(true);
    expect(hasLightning(gap)).toBe(false);
  });

  it('names a lift colour only from the climb minimum', () => {
    expect(liftColorHexFor(null)).toBeNull();
    expect(liftColorHexFor(MARGINAL_CLIMB_MPS - 0.01)).toBeNull();
    expect(liftColorHexFor(2)).toMatch(/^#/);
  });
});

describe('windLabel', () => {
  const format = { ...data([]).format, wind: (mps: number) => mps.toFixed(), gust: (mps: number) => Math.ceil(mps).toFixed() };

  it('joins a gust that reads stronger to its wind', () => {
    expect(windLabel(format, 25, 26.2)).toBe('25 G 27');
    expect(windLabel(format, 25.4, 25)).toBe('25');
    expect(windLabel(format, 24.6, 24.8)).toBe('25');
    expect(windLabel(format, 25, null)).toBe('25');
  });
});

describe('buildRouteWindArrows', () => {
  const toLocal = (_lat: number, lon: number, altM: number) => new THREE.Vector3(lon, altM, 0);
  const format = data([]).format;
  const positions = (group: THREE.Group) => {
    const at = (group.children.find(child => child instanceof THREE.Mesh) as THREE.Mesh).geometry.getAttribute('position');
    return Array.from({ length: at.count / 18 }, (_, i) => [at.getX(i * 18), at.getY(i * 18)]);
  };

  /** Ground positions of the arrows of a 40 km route whose stations stand at `eastOf(metres)`. */
  const arrowsAt = (eastOf: (metres: number) => number) => {
    const samples = [0, 20_000, 40_000].map(metres => ({ ...known, metres, lon: eastOf(metres), groundWind: [0.5, 0] as const }));
    return positions(buildRouteWindArrows(samples, [], 40_000, toLocal, format, []).group);
  };

  it('draws a light ground wind near the ground, once at a place the route passes twice', () => {
    const y = known.groundM + 80;
    expect(arrowsAt(metres => metres)).toEqual([[10_000, y], [20_000, y], [30_000, y]]);
    expect(arrowsAt(metres => Math.min(metres, 40_000 - metres))).toEqual([[10_000, y], [20_000, y]]);
  });

  it('shows the available levels at climbs all the way to the last leg', () => {
    const climbs = Array.from({ length: 33 }, (_, i) => sample(2500 + i * 5000));
    const samples = [0, 165_000].map(metres => ({
      ...known, metres, lon: metres, windAtAlt: (z: number) => z < 1800 ? [5, 0] as const : null
    }));
    const { group } = buildRouteWindArrows(samples, [], 165_000, toLocal, format, climbs);
    expect(positions(group)).toEqual(climbs.flatMap(({ metres }) => [[metres, 1020], [metres, 1440]]));
  });

  it('spreads a bounded number of masts over hundreds of short climbs', () => {
    const climbs = Array.from({ length: 500 }, (_, i) => sample(i * 1000));
    const samples = [0, 500_000].map(metres => ({ ...known, metres, lon: metres, groundWind: [3, 0] as const }));
    const { group } = buildRouteWindArrows(samples, [], 500_000, toLocal, format, climbs);
    const arrows = positions(group);
    expect(arrows.length).toBeLessThanOrEqual(65);
    expect(arrows.at(-1)![0]).toBeGreaterThan(490_000);
  });

  it('leaves out the mast where the only wind is at the wing', () => {
    const samples = [0, 40_000].map(metres => ({ ...known, metres, lon: metres, windAtAlt: () => null }));
    const { group } = buildRouteWindArrows(samples, [], 40_000, toLocal, format, [sample(15_000)]);
    expect(group.children).toHaveLength(0);
  });

  const gaps = [{ wind: null }, { wind: [0, 0] }, { wind: [NaN, 2] }, { wind: [Infinity, 1] }] as const;
  it.each(gaps)('keeps nearby readings when a climb has unusable wind $wind', ({ wind }) => {
    const samples = [0, 8000, 10_000, 18_000, 20_000, 30_000, 40_000].map(metres => ({
      ...known, metres, lon: metres,
      groundWind: metres === 8000 || metres === 18_000 ? wind : [3, 0] as const
    }));
    const { group } = buildRouteWindArrows(samples, [], 40_000, toLocal, format, [sample(8000), sample(18_000)]);
    expect(positions(group).map(([x]) => x)).toEqual([10_000, 20_000, 30_000]);
  });
});

it('reports new warnings, gusts, wind and terrain at a stationary point once each', () => {
  const readings: ReturnType<typeof pointTelemetry>[] = [];
  const tell = reportChanges(t => readings.push(t));
  const point = { ...sample(0, [2, 0]), gustMps: 5 };
  const initial = pointTelemetry(point, 0);
  tell(initial);
  tell({ ...initial });
  tell({ ...initial, verdict: 'no' });
  tell({ ...initial, verdict: 'no', gustMps: 11 });
  const fresh = { ...point, verdict: 'no', gustMps: 11, windU: 6 } as const;
  tell(pointTelemetry(fresh, 0));
  tell(pointTelemetry({ ...fresh, groundM: 620 }, 0));
  tell(pointTelemetry({ ...fresh, groundM: 620 }, 0));
  expect(readings).toHaveLength(5);
  expect(readings.at(-1)).toMatchObject({ verdict: 'no', gustMps: 11, windSpeedMps: 6, aglM: 1580 });
});

describe('dataKey', () => {
  it('tracks moved vertices, height references and changes above the sampled altitude', () => {
    const zone = {
      id: 'a', name: 'Airspace', kind: 'ctl', floorM: 100, ceilingM: 1000, floorAgl: false, ceilingAgl: false,
      rings: [[[8, 46], [9, 47], [8, 47]]]
    } as const;
    const scene = { ...data([known]), airspace: [zone] };
    const key = dataKey(scene);
    expect(dataKey({ ...scene, samples: [{ ...known, lat: known.lat + 0.00001 }] })).not.toBe(key);
    expect(dataKey({ ...scene, airspaceLack: 'Loading airspace' })).not.toBe(key);
    expect(dataKey({ ...scene, airspace: [{ ...zone, rings: [[[8, 46], [9, 47], [8.00001, 47]]] }] })).not.toBe(key);
    expect(dataKey({ ...scene, airspace: [{ ...zone, floorAgl: true }] })).not.toBe(key);
    expect(dataKey({ ...scene, airspace: [{ ...zone, ceilingAgl: true }] })).not.toBe(key);
    const wind = (u: number) => dataKey(data([{ ...known, windAtAlt: () => [1, 1], windProfile: [3000, u, 2] }]));
    expect(wind(4)).not.toBe(wind(5));
  });

  it('changes when forecast values arrive and holds for equal data', () => {
    const empty = dataKey(data([known, gap]));
    expect(dataKey(data([known, gap]))).toBe(empty);
    expect(dataKey(data([known, { ...gap, topM: 2100 }]))).not.toBe(empty);
    expect(dataKey(data([known, { ...gap, windAtAlt: () => [1, 1] }]))).not.toBe(empty);
    expect(dataKey(data([known, { ...gap, groundWind: [1, 1] }]))).not.toBe(empty);
    expect(dataKey({ ...data([known, gap]), format: { ...data([]).format, key: 'ft' } })).not.toBe(empty);
    expect(dataKey({ ...data([known, gap]), theme: { ...THEME, basemap: 'topo' } })).not.toBe(empty);
  });
});

describe('buildFlightTrack without a way', () => {
  it('stays bounded when an arrival time is unknown', () => {
    const route = samples();
    const open = [...route.slice(0, -1), { ...route.at(-1)!, timeMs: Number.POSITIVE_INFINITY }];
    const track = buildFlightTrack(open, 10_000);
    expect(track.points.length).toBeLessThanOrEqual(961);
    expect(Number.isFinite(track.totalDurationS)).toBe(true);
  });
});

describe('telemetry', () => {
  const at = { phase: 'glide', varioMps: -1.2 } as const;
  it('names a glide ratio only while the wing sinks', () => {
    expect(glideRatioOf(at, 10, 1.25, true)).toBeCloseTo(8);
    expect(glideRatioOf({ ...at, varioMps: 1 }, 10, 1.25, true)).toBeNull();
    expect(glideRatioOf({ ...at, phase: 'thermal' }, 10, 1.25, false)).toBeNull();
  });
});
