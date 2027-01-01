import { describe, expect, it } from 'vitest';
import { destinationPoint, distanceM } from '@av/contracts/geometry';
import { KPH_PER_MPS } from '@av/contracts/units';
import type { XcTurnpoint } from '@av/contracts/xc-route';
import { DRIFT_CAP_M, capDrift } from './flight.ts';
import { linkVertices, type CandidateVertex } from './candidate-graph.ts';
import { solveXcOpenGrid } from './grid-solver.ts';
import { computeRowInvDx, locateLatticePoint, type XcFrameMeta, type XcLattice } from './index.ts';
import { createChainEvaluator } from './leg-evaluator.ts';
import { XC_POLAR_PRESETS, courseGroundSpeedMps, effectiveXcAirspeedMps } from './polar.ts';

const N = 45, MID = 22, CELLS = N * N, F = 7, SPACING_M = 6000, GROUND_M = 600;
const polar = XC_POLAR_PRESETS['pg-sport'];
const launch: XcTurnpoint = { lat: 45, lon: 6 };

/** Flat land, one lift and one wind everywhere. */
function uniform(climbMps: number, ceilingM: number, windU: number, windV: number): XcLattice {
  const frames: XcFrameMeta[] = Array.from({ length: F }, (_, i) => {
    const validMs = Date.UTC(2026, 6, 20, 9 + i);
    return { id: `d${i}`, validTime: new Date(validMs).toISOString(), validMs };
  });
  const lats = Float64Array.from({ length: CELLS }, (_, i) => 45 + (Math.floor(i / N) - MID) * (SPACING_M / 111_195));
  const lons = Float64Array.from({ length: CELLS }, (_, i) => 6 + ((i % N) - MID) * (SPACING_M / (111_195 * Math.cos(Math.PI / 4))));
  return {
    model: 'synthetic', buildId: 'drift', localSolarDate: '2026-07-20',
    columns: N, rows: N, dxM: SPACING_M, dyM: SPACING_M, rowInvDx: computeRowInvDx(N, N, lats, lons, SPACING_M),
    wrapLongitude: false, frames, lats, lons,
    groundM: new Float32Array(CELLS).fill(GROUND_M), crestM: new Float32Array(CELLS).fill(GROUND_M),
    covered: new Uint8Array(CELLS).fill(1), land: new Uint8Array(CELLS).fill(1),
    climbMps: new Float32Array(F * CELLS).fill(climbMps), ceilingM: new Float32Array(F * CELLS).fill(ceilingM),
    windU: new Float32Array(F * CELLS).fill(windU), windV: new Float32Array(F * CELLS).fill(windV),
    hazard: new Uint8Array(F * CELLS), unavailable: new Uint8Array(F * CELLS), daylight: new Uint8Array(F * CELLS).fill(1)
  };
}

function vertex(lattice: XcLattice, tp: XcTurnpoint): CandidateVertex {
  const at = locateLatticePoint(lattice, tp.lat, tp.lon);
  return { tp, fx: at.fx, fy: at.fy, clipped: false, distM: distanceM(launch, tp), azDeg: 0, score: 1 };
}

/** The one leg from launch toward `bearing`, flown from the first frame. */
function legFrom(lattice: XcLattice, bearing: number, lengthM: number) {
  const goal = destinationPoint(launch, bearing, lengthM);
  const vertices = [vertex(lattice, launch), vertex(lattice, goal)];
  const graph = { vertices, ...linkVertices(vertices, 'open') };
  const daylight = Array.from({ length: F }, (_, i) => i);
  const ev = createChainEvaluator(lattice, polar, graph, locateLatticePoint(lattice, launch.lat, launch.lon).cell, GROUND_M, daylight);
  const route = ev.evalChain([0, 1], 0, 'open');
  return { route, distM: graph.pairDistM[1]!, ux: graph.pairUx[1]!, uy: graph.pairUy[1]! };
}

/** Leg speed, km/h, of a leg flown from the drifted top of the climb straight to the turnpoint in uniform wind. */
function expectedKmh(distM: number, ux: number, uy: number, vAir: number, wu: number, wv: number, climbS: number): number {
  const [ke, kn] = capDrift(wu * climbS, wv * climbS, Math.min(DRIFT_CAP_M, distM / 2));
  const gx = distM * ux - ke, gy = distM * uy - kn, g = Math.hypot(gx, gy);
  return (distM / (g / courseGroundSpeedMps(vAir, wu, wv, gx / g, gy / g, 0))) * KPH_PER_MPS;
}

describe('thermal drift in climbs timed as standing still', () => {
  const climb = 2.5, ceiling = 2600, climbS = (ceiling - GROUND_M) / climb, vAir = effectiveXcAirspeedMps(polar, climb);

  it.each([
    ['tail', 90, 3, 0],
    ['head', 90, -3, 0],
    ['cross', 90, 0, 3],
    ['quartering', 45, 2, -2]
  ])('flies leg 1 from where the climb-out drifted (%s wind), as the closed form says', (_, bearing, wu, wv) => {
    const { route, distM, ux, uy } = legFrom(uniform(climb, ceiling, wu, wv), bearing, 40_000);
    expect(route).not.toBeNull();
    expect(route!.launchDwellSeconds).toBe(Math.round(climbS));
    expect(route!.legSpeedsKmh![0]!).toBeCloseTo(expectedKmh(distM, ux, uy, vAir, wu, wv, climbS), 1);
    // The drift credit is what moves it: without it the leg is flown at the plain wind triangle.
    const still = courseGroundSpeedMps(vAir, wu, wv, ux, uy, 0) * KPH_PER_MPS;
    // A crosswind drift is flown back: slower.
    if (wu * ux + wv * uy > 1) expect(route!.legSpeedsKmh![0]!).toBeGreaterThan(still);
    else expect(route!.legSpeedsKmh![0]!).toBeLessThan(still);
  });

  it('solves |D - W t| = S (t - T) in uniform wind when the cap does not bite', () => {
    const wu = 2, wv = 1, { route, distM, ux, uy } = legFrom(uniform(climb, ceiling, wu, wv), 60, 40_000);
    const legS = distM / (route!.legSpeedsKmh![0]! / KPH_PER_MPS), t = climbS + legS;
    expect(Math.hypot(distM * ux - wu * t, distM * uy - wv * t)).toBeCloseTo(vAir * (t - climbS), -1);
  });

  it('credits at most the cap, however long a weak climb drifts in strong wind', () => {
    const weak = 0.6, wu = 6, weakS = (ceiling - GROUND_M) / weak;
    expect(wu * weakS).toBeGreaterThan(3 * DRIFT_CAP_M);
    const { route, distM, ux, uy } = legFrom(uniform(weak, ceiling, wu, 0), 90, 40_000);
    expect(route!.legSpeedsKmh![0]!).toBeCloseTo(expectedKmh(distM, ux, uy, effectiveXcAirspeedMps(polar, weak), wu, 0, weakS), 1);
  });

  it('credits at most half of a short leg, so a downwind turnpoint is still flown to', () => {
    const wu = 4, { route, distM } = legFrom(uniform(climb, ceiling, wu, 0), 90, 5000);
    expect(distM / 2).toBeLessThan(wu * climbS);
    // Half the leg is drifted, half flown: at most about twice the plain downwind speed.
    expect(route!.legSpeedsKmh![0]!).toBeLessThanOrEqual(2.05 * (vAir + wu) * KPH_PER_MPS);
  });

  it('leaves a calm day exactly as it was', () => {
    const { route, distM, ux, uy } = legFrom(uniform(climb, ceiling, 0, 0), 90, 40_000);
    expect(route!.legSpeedsKmh![0]!).toBe(Math.floor((courseGroundSpeedMps(vAir, 0, 0, ux, uy) * KPH_PER_MPS) * 100) / 100);
    void distM;
  });

  it('adds the drift to the map reach from a launch downwind, and none to a launch without lift', () => {
    const lattice = uniform(climb, ceiling, 3, 0), origin = locateLatticePoint(lattice, launch.lat, launch.lon).cell;
    for (let f = 0; f < F; f++) lattice.climbMps[f * CELLS + origin - 5] = 0;
    const solved = solveXcOpenGrid(lattice, polar);
    const calm = solveXcOpenGrid(uniform(climb, ceiling, 0, 0), polar);
    expect(solved.openM[origin]!).toBeGreaterThan(calm.openM[origin]!);
    expect(solved.openM[origin - 5]).toBe(0);
    // Downwind is the best heading on a windy day.
    expect(solved.bearingDeg[origin]).toBeGreaterThanOrEqual(45);
    expect(solved.bearingDeg[origin]).toBeLessThanOrEqual(135);
  });
});
