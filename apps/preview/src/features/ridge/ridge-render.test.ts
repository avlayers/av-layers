import { describe, expect, it } from 'vitest';
import { STABLE_NONE, STABLE_SLIGHT, STABLE_STRONG } from '@av/contracts/wind-data';
import { renderRidgeTile, type RidgeWind } from './ridge-render';
import { LATTICE, RidgeState, STABLE_MAX_MPS, TILE_PX } from './ridge-rules';
import type { RidgeTile } from './ridge-tile';

const uniform = (east: number, rix = 0, relief = 300): RidgeTile => ({ x: 0, y: 0, step: 0.01, east: new Int8Array(512 * 512).fill(east * 100), north: new Int8Array(512 * 512), relief: new Float32Array(128 * 128).fill(relief), rix: new Float32Array(32 * 32).fill(rix) });
const wind = (u: number, { gust = NaN, stable = STABLE_NONE, v = 0 } = {}): RidgeWind => {
  const n = LATTICE * LATTICE;
  return { u: new Float32Array(n).fill(u), v: new Float32Array(n).fill(v), gust: new Float32Array(n).fill(gust), stable: new Uint8Array(n).fill(stable) };
};
const ramp = new Uint8Array(1024).map((_, i) => i % 4 === 3 ? 200 : 100);
/** State at the centre of map tile 10/500/380, over one response tile. */
const centre = (tile: RidgeTile | 'flat' | null, w: RidgeWind) => renderRidgeTile(10, 500, 380, () => tile, w, ramp, 5).state[256 * TILE_PX + 256];

describe('renderRidgeTile', () => {
  it('draws net climb = exp(−2 RIX) × w − 1.2 and clears sink', () => {
    expect(centre(uniform(0.3), wind(6))).toBe(RidgeState.Climb); // 1.8 − 1.2
    expect(centre(uniform(0.3), wind(3))).toBe(RidgeState.Clear); // 0.9 − 1.2
    expect(centre(uniform(0.3, 0.3), wind(6))).toBe(RidgeState.Clear); // 0.99 − 1.2
  });

  it('keys the stable-air winds by class', () => {
    expect([STABLE_NONE, STABLE_SLIGHT, STABLE_STRONG].map(c => STABLE_MAX_MPS[c])).toEqual([-1, 5.7, 8.1]);
  });

  it('hatches in order: not modelled, too strong, lee, stable air, steep', () => {
    expect(centre(null, wind(6))).toBe(RidgeState.NotModelled);
    expect(centre(uniform(0.3), wind(NaN))).toBe(RidgeState.NotModelled);
    expect(centre(uniform(0.3), wind(10))).toBe(RidgeState.TooStrong);
    expect(centre(uniform(0.3), wind(6, { gust: 12.3 }))).toBe(RidgeState.TooStrong);
    expect(centre(uniform(-0.3), wind(5))).toBe(RidgeState.Lee);
    expect(centre(uniform(-0.3), wind(4))).toBe(RidgeState.Clear); // under 15 km/h
    expect(centre(uniform(0.3), wind(5.5, { stable: STABLE_SLIGHT }))).toBe(RidgeState.Stable);
    expect(centre(uniform(0.3), wind(6, { stable: STABLE_SLIGHT }))).toBe(RidgeState.Climb);
    expect(centre(uniform(0.3), wind(8, { stable: STABLE_STRONG }))).toBe(RidgeState.Stable);
    expect(centre(uniform(0.3, 0.5), wind(6))).toBe(RidgeState.NotModelled);
    expect(centre('flat', wind(6))).toBe(RidgeState.Clear);
  });

  it('carries lee downwind five times the relief, inside the tile', () => {
    // A sink strip at the tile's west edge under a 6 m/s westerly; 10/500/380 pixels are about 60 m.
    const tile = uniform(0, 0, 200);
    for (let r = 0; r < 512; r++) for (let c = 0; c < 8; c++) tile.east[r * 512 + c] = -30;
    const { state } = renderRidgeTile(10, 500, 380, () => tile, wind(6), ramp, 5);
    const row = 256 * TILE_PX;
    expect([state[row + 4], state[row + 12]]).toEqual([RidgeState.Lee, RidgeState.Lee]);
    expect(state[row + 40]).toBe(RidgeState.Clear); // beyond 1 km
  });
});
