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
});
