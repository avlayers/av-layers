import { describe, expect, it } from 'vitest';
import { omegaFromGeometricWPaS } from '@av/thermodynamics';
import { boundaryLayerMotion, type VerticalMotionLevel } from './convergence.js';

// A 10 °C isothermal column, dry, with pressure from the hypsometric equation.
const scaleHeightM = 287.05 * 283.15 / 9.80665, terrainM = 500, surfaceHpa = 950;
const pressureAt = (z: number) => surfaceHpa * Math.exp(-(z - terrainM) / scaleHeightM);
const column = (w: (z: number) => number, heights = [600, 800, 1000, 1200, 1500, 2000, 2500, 3000]): VerticalMotionLevel[] =>
  heights.map(heightM => ({ heightM, temperatureC: 10, pressureHpa: pressureAt(heightM), dewPointC: null,
    omegaPaS: omegaFromGeometricWPaS(w(heightM), pressureAt(heightM), 10), uMps: heightM / 100, vMps: -2 }));
const motion = (levels: VerticalMotionLevel[], depthM: number, groundW = 0) =>
  boundaryLayerMotion(levels, levels.length, terrainM, surfaceHpa, depthM, { wMps: groundW, uMps: 0, vMps: -2 }, { wMps: 0, uMps: 0, vMps: 0 });
const mean = (levels: VerticalMotionLevel[], depthM: number, groundW = 0) => { const w = motion(levels, depthM, groundW).wMps; return Number.isNaN(w) ? null : w; };

describe('boundaryLayerMotion', () => {
  it('averages the wind over the same layer as w', () => {
    const result = motion(column(() => 0.8), 1500);
    expect(result.vMps).toBeCloseTo(-2, 6);
    // u = z / 100 over 875–2000 m, mass-weighted towards the bottom.
    expect(result.uMps).toBeGreaterThan(13);
    expect(result.uMps).toBeLessThan(14.375);
  });

  it('returns a uniform updraft', () => {
    expect(mean(column(() => 0.8), 1500)).toBeCloseTo(0.8, 6);
  });

  it('weights by mass over the upper three quarters of the layer', () => {
    // w rises linearly with height: the mass-weighted mean sits just below the height midpoint of [875, 2000].
    const levels = column(z => (z - terrainM) / 1000);
    const value = mean(levels, 1500)!;
    expect(value).toBeLessThan((375 + 1500) / 2 / 1000);
    expect(value).toBeGreaterThan(0.9);
  });

  it('uses the terrain-following ground w below the first level', () => {
    // Depth 600 m spans 650–1100 m; with no level below 1000 m, ground w carries the lower part.
    const calm = mean(column(() => 0), 600, 0)!, forced = mean(column(() => 0, [1000, 1200, 1500]), 600, 1)!;
    expect(calm).toBe(0);
    expect(forced).toBeGreaterThan(0);
    expect(forced).toBeLessThan(1);
  });

  it('is unavailable without an interior level, past the profile top or with missing motion inside', () => {
    expect(mean(column(() => 1, [600, 3000]), 1500)).toBeNull();
    expect(mean(column(() => 1, [600, 800, 1000]), 1500)).toBeNull();
    const gap = column(() => 1); gap[3] = { ...gap[3]!, omegaPaS: null };
    expect(mean(gap, 1500)).toBeNull();
    // A missing level above the layer top is never read.
    const high = column(() => 1); high[7] = { ...high[7]!, omegaPaS: null };
    expect(mean(high, 1500)).toBeCloseTo(1, 6);
  });
});
