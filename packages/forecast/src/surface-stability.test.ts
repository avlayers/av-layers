import { describe, expect, it } from 'vitest';
import { STABLE_MASK, STABLE_NONE, STABLE_SHIFT, STABLE_SLIGHT, STABLE_STRONG, STABLE_UNKNOWN } from '@av/contracts/wind-data';
import type { NativeDiagnosticInput } from '@av/soaring';
import type { NormalizedFrame } from './inputs.js';
import { surfaceStabilityK, surfaceStabilityPass } from './surface-stability.js';

/** A column at `ground` m with 2 m air at `t2` °C and one level `agl` m up at `t` °C, pressures from a 8.3 km scale height. */
function column(ground: number, t2: number, levels: readonly (readonly [agl: number, t: number])[]) {
  const p = (z: number) => 1013.25 * Math.exp(-z / 8300);
  return { terrainM: ground, surfaceTemperatureC: t2, surfacePressureHpa: p(ground + 2),
    levels: levels.map(([agl, t]) => ({ heightM: ground + agl, temperatureC: t, pressureHpa: p(ground + agl) })) };
}

describe('surfaceStabilityK', () => {
  it('reads a sunny afternoon negative, a clear calm night positive and dry-neutral air near zero', () => {
    // Dry adiabatic cooling is 0.98 K per 100 m: θ is constant through it.
    expect(surfaceStabilityK(column(300, 20, [[100, 18.0]]), 1)).toBeLessThan(-0.5);
    expect(surfaceStabilityK(column(300, 5, [[100, 8]]), 1)).toBeGreaterThan(3);
    expect(surfaceStabilityK(column(300, 15, [[100, 15 - 0.98 * 0.98]]), 1)).toBeCloseTo(0, 1);
  });

  it('uses the level nearest 100 m within 50 to 400 m, and is NaN with none', () => {
    const near = column(0, 10, [[30, 20], [80, 10], [250, 0]]);
    expect(surfaceStabilityK(near, 3)).toBeCloseTo(surfaceStabilityK(column(0, 10, [[80, 10]]), 1), 6);
    expect(surfaceStabilityK(column(0, 10, [[30, 20], [600, 10]]), 2)).toBeNaN();
  });

  it('counts a level above 150 m as 150 m up, so a coarse level keeps a shallow inversion', () => {
    // 1 K of θ rise to a 300 m level: 0.33 K per 98 m spread over the layer, 0.66 K as drawn.
    const deep = column(0, 10, [[300, 10 - 3 * 0.98 + 1]]);
    expect(surfaceStabilityK(deep, 1)).toBeCloseTo(1 * 98 / 148, 1);
  });
});

describe('surfaceStabilityPass', () => {
  it('gives a sea cell the lesser of its own and its nearest land, and classes each cell', () => {
    // A 9 × 1 grid: sea, sea, land (neutral), land (slightly stable), and sea five cells out, beyond any land.
    const width = 9, frame = { grid: { kind: 'regular-latlon', width, height: 1, lon0: 0, lat0: 0, dx: 0.01, dy: -0.01, wrapLongitude: false, earthRadiusM: 6371229 },
      activeIndices: Uint32Array.from([0, 1, 2, 3, 8]) } as unknown as NormalizedFrame;
    const pass = surfaceStabilityPass(frame);
    const cells: [number, number, number][] = [[0, 10, 14], [0, 10, 14], [100, 10, 9], [100, 10, 9.8], [0, 10, 14]];
    cells.forEach(([ground, t2, t], i) => pass.column(i, column(ground, t2, [[100, t]]) as unknown as NativeDiagnosticInput, 1));
    const out: number[] = [];
    pass.finish((i, bits) => { out[i] = (bits & STABLE_MASK) >> STABLE_SHIFT; });
    expect(out).toEqual([STABLE_NONE, STABLE_NONE, STABLE_NONE, STABLE_SLIGHT, STABLE_STRONG]);
    expect(STABLE_UNKNOWN).toBe(0);
  });

  it('reaches land across the wrapped longitude, and fills a sea cell with no level of its own', () => {
    const width = 8, frame = { grid: { kind: 'regular-latlon', width, height: 1, lon0: 0, lat0: 0, dx: 45, dy: -1, wrapLongitude: true, earthRadiusM: 6371229 },
      activeIndices: Uint32Array.from([0, 7]) } as unknown as NormalizedFrame;
    const pass = surfaceStabilityPass(frame);
    pass.column(0, column(0, 10, [[100, 14]]) as unknown as NativeDiagnosticInput, 1);
    pass.column(1, column(100, 10, [[100, 9]]) as unknown as NativeDiagnosticInput, 1);
    const out: number[] = [];
    pass.finish((i, bits) => { out[i] = bits >> STABLE_SHIFT; });
    expect(out).toEqual([STABLE_NONE, STABLE_NONE]);
    const empty = surfaceStabilityPass(frame);
    empty.column(0, column(0, 10, []) as unknown as NativeDiagnosticInput, 0);
    empty.column(1, column(100, 10, [[100, 10.5]]) as unknown as NativeDiagnosticInput, 1);
    empty.finish((i, bits) => { out[i] = bits >> STABLE_SHIFT; });
    expect(out).toEqual([STABLE_STRONG, STABLE_STRONG]);
  });
});
