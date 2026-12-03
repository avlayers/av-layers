import { describe, expect, it } from 'vitest';
import { omegaFromGeometricWPaS } from '@av/thermodynamics';
import { aloftW, boundaryLayerW, terrainForcedW, unexplainedW, type VerticalMotionLevel } from './convergence.js';

// A 10 °C isothermal column, dry, with pressure from the hypsometric equation.
const scaleHeightM = 287.05 * 283.15 / 9.80665, terrainM = 500, surfaceHpa = 950;
const pressureAt = (z: number) => surfaceHpa * Math.exp(-(z - terrainM) / scaleHeightM);
const column = (w: (z: number) => number, heights = [600, 800, 1000, 1200, 1500, 2000, 2500, 3000]): VerticalMotionLevel[] =>
  heights.map(heightM => ({ heightM, temperatureC: 10, pressureHpa: pressureAt(heightM), dewPointC: null,
    omegaPaS: omegaFromGeometricWPaS(w(heightM), pressureAt(heightM), 10) }));
const mean = (levels: VerticalMotionLevel[], depthM: number, groundW = 0) => {
  const w = boundaryLayerW(levels, levels.length, terrainM, surfaceHpa, depthM, groundW);
  return Number.isNaN(w) ? null : w;
};

describe('boundaryLayerW', () => {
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

  it('integrates a linear ramp exactly, on dense and sparse profiles', () => {
    // Mass-weighted mean height of [l, h] AGL under p ∝ exp(−z/H), for w = z / 1000.
    const l = 375, h = 1500, H = scaleHeightM;
    const exact = ((l + H) * Math.exp(-l / H) - (h + H) * Math.exp(-h / H)) / (Math.exp(-l / H) - Math.exp(-h / H)) / 1000;
    expect(mean(column(z => (z - terrainM) / 1000), 1500)).toBeCloseTo(exact, 9);
    expect(mean(column(z => (z - terrainM) / 1000, [2000, 2500]), 1500)).toBeCloseTo(exact, 9);
  });

  it('is unavailable where pressure does not fall with height', () => {
    const levels = column(() => 1);
    levels[2] = { ...levels[2]!, pressureHpa: levels[1]!.pressureHpa! + 1 };
    expect(mean(levels, 1500)).toBeNull();
  });

  it('uses the terrain-following ground w below the first level', () => {
    // Depth 600 m spans 650–1100 m; with no level below 1000 m, ground w carries the lower part.
    const calm = mean(column(() => 0), 600, 0)!, forced = mean(column(() => 0, [1000, 1200, 1500]), 600, 1)!;
    expect(calm).toBe(0);
    expect(forced).toBeGreaterThan(0);
    expect(forced).toBeLessThan(1);
  });

  it('interpolates across a layer between two levels, and is unavailable past the profile top or with missing motion inside', () => {
    expect(mean(column(() => 1, [600, 3000]), 1500)).toBeCloseTo(1, 6);
    expect(mean(column(() => 1, [600, 800, 1000]), 1500)).toBeNull();
    const gap = column(() => 1); gap[3] = { ...gap[3]!, omegaPaS: null };
    expect(mean(gap, 1500)).toBeNull();
    // A missing level above the layer top is never read.
    const high = column(() => 1); high[7] = { ...high[7]!, omegaPaS: null };
    expect(mean(high, 1500)).toBeCloseTo(1, 6);
  });
});

describe('terrainForcedW', () => {
  const windy = (u: number): VerticalMotionLevel[] => column(() => 0).map(level => ({ ...level, uMps: u, vMps: 0 }));
  const forced = (levels: VerticalMotionLevel[], decayM: number, groundW = 0.3) => terrainForcedW(levels, levels.length, terrainM, surfaceHpa, 1500, groundW, 0.03, 0, decayM);

  it('dots each level wind with the slope and decays it with height above ground', () => {
    // 10 m/s up a 3% slope is 0.3 m/s at ground; a decay far deeper than the layer keeps it whole.
    expect(forced(windy(10), 1e9)).toBeCloseTo(0.3, 5);
    const decayed = forced(windy(10), 1500);
    expect(decayed).toBeLessThan(0.3 * Math.exp(-375 / 1500));
    expect(decayed).toBeGreaterThan(0.3 * Math.exp(-1));
    expect(forced(windy(-10), 1e9, -0.3)).toBeCloseTo(-0.3, 5);
  });

  it('is unavailable when a level in the layer lacks wind', () => {
    const gap = windy(10); gap[2] = { ...gap[2]!, uMps: null };
    expect(forced(gap, 1500)).toBeNaN();
    expect(forced(column(() => 0), 1500)).toBeNaN();
  });
});

describe('aloftW', () => {
  const above = (levels: VerticalMotionLevel[], depthM: number, u = 20) => aloftW(levels.map(level => ({ ...level, uMps: u, vMps: 0 })), levels.length, terrainM, surfaceHpa, depthM);
  // Depth 500 m puts the window at 2000–3500 m MSL.
  const heights = [600, 1000, 1500, 2000, 2500, 3000, 3500, 4000];

  it('averages w over 1000 to 2500 m above the layer top', () => {
    expect(above(column(z => z >= 2000 ? 0.6 : -1, heights), 500)).toBeCloseTo(0.6, 5);
  });

  it('reads a profile that ends inside the window from at least 1000 m of it', () => {
    expect(above(column(() => 0.6), 500)).toBeCloseTo(0.6, 5);
    expect(above(column(() => 0.6), 1100)).toBeNaN();
  });

  it('weights the mean by the window\'s wind speed, from nothing at 5 m/s to all of it at 10 m/s', () => {
    const levels = column(() => 0.6, heights);
    expect(above(levels, 500, 3)).toBe(0);
    expect(above(levels, 500, -5)).toBe(0);
    expect(above(levels, 500, 7.5)).toBeCloseTo(0.3, 5);
    expect(above(levels, 500, -10)).toBeCloseTo(0.6, 5);
    // A calm window never reads its w; a window without wind is unknown.
    expect(above(column(z => z >= 2000 ? NaN : 0, heights), 500, 3)).toBe(0);
    expect(aloftW(levels, levels.length, terrainM, surfaceHpa, 500)).toBeNaN();
  });
});

describe('unexplainedW', () => {
  it('removes a same-sign part towards zero and never past it', () => {
    expect(unexplainedW(1, 0.4, 0)).toBeCloseTo(0.6, 6);
    expect(unexplainedW(-1, 0, -0.4)).toBeCloseTo(-0.6, 6);
    expect(unexplainedW(1, 1.5, 0)).toBe(0);
    expect(unexplainedW(-1, -0.2, -1.5)).toBe(0);
  });

  it('removes the larger part, not the sum of both', () => {
    expect(unexplainedW(1, 0.4, 0.3)).toBeCloseTo(0.6, 6);
    expect(unexplainedW(-1, -0.3, -0.4)).toBeCloseTo(-0.6, 6);
    expect(unexplainedW(1, -0.9, 0.3)).toBeCloseTo(0.7, 6);
  });

  it('keeps motion that opposing or missing parts cannot explain', () => {
    expect(unexplainedW(1, -0.5, -2)).toBe(1);
    expect(unexplainedW(-1, 0.5, 0)).toBe(-1);
    expect(unexplainedW(1, 0, 0)).toBe(1);
    expect(unexplainedW(1, NaN, NaN)).toBe(1);
    expect(unexplainedW(NaN, 1, 1)).toBeNaN();
  });
});
