import { describe, expect, it } from 'vitest';
import { STABLE_NONE, STABLE_SLIGHT, STABLE_STRONG, STABLE_UNKNOWN } from '@av/contracts/wind-data';
import { renderRidgeTile, type RidgeTileAt, type RidgeWind } from './ridge-render';
import { LATTICE, RidgeState, STABLE_LOST, TILE_PX } from './ridge-rules';
import type { RidgeTile } from './ridge-tile';

const uniform = (east: number, rix = 0, relief = 300): RidgeTile => ({ x: 0, y: 0, step: 0.01, east: new Int8Array(512 * 512).fill(east * 100), north: new Int8Array(512 * 512), relief: new Float32Array(128 * 128).fill(relief), rix: new Float32Array(32 * 32).fill(rix) });
const wind = (u: number, { gust = 0, stable = STABLE_NONE, v = 0, night = 0 } = {}): RidgeWind => {
  const n = LATTICE * LATTICE;
  return { u: new Float32Array(n).fill(u), v: new Float32Array(n).fill(v), gust: new Float32Array(n).fill(gust), stable: new Uint8Array(n).fill(stable), night: new Uint8Array(n).fill(night) };
};
const ramp = new Uint8Array(1024).map((_, i) => i % 4 === 3 ? 200 : 100);
const states = (z: number, x: number, y: number, tileAt: RidgeTileAt, w: RidgeWind) => {
  const state = new Uint8Array(TILE_PX * TILE_PX);
  renderRidgeTile(z, x, y, tileAt, w, ramp, 5, state);
  return state;
};
/** State at the centre of map tile 10/500/380, over one response tile. */
const centre = (tile: ReturnType<RidgeTileAt>, w: RidgeWind) => states(10, 500, 380, () => tile, w)[256 * TILE_PX + 256];

describe('renderRidgeTile', () => {
  it('draws net climb = exp(−2 RIX) × w − 1.2 and clears sink', () => {
    expect(centre(uniform(0.3), wind(6))).toBe(RidgeState.Climb); // 1.8 − 1.2
    expect(centre(uniform(0.3), wind(3))).toBe(RidgeState.Clear); // 0.9 − 1.2
    expect(centre(uniform(0.3, 0.3), wind(6))).toBe(RidgeState.Clear); // 0.99 − 1.2
  });

  it('hatches in order: unknown, too strong, missing gust, lee, stable air, steep', () => {
    expect(centre('unknown', wind(6))).toBe(RidgeState.Unknown);
    expect(centre(uniform(0.3), wind(NaN))).toBe(RidgeState.Unknown);
    expect(centre(uniform(0.3), wind(10))).toBe(RidgeState.TooStrong);
    expect(centre(uniform(0.3), wind(6, { gust: 12.3 }))).toBe(RidgeState.TooStrong);
    expect(centre(uniform(0.3), wind(10, { gust: NaN }))).toBe(RidgeState.TooStrong);
    expect(centre(uniform(0.3), wind(6, { gust: NaN }))).toBe(RidgeState.Unknown);
    expect(centre(uniform(-0.3), wind(5))).toBe(RidgeState.Lee);
    expect(centre(uniform(-0.3), wind(4))).toBe(RidgeState.Clear); // under 15 km/h
    expect(centre(uniform(0.3), wind(5.5, { stable: STABLE_SLIGHT }))).toBe(RidgeState.Stable);
    expect(centre(uniform(0.3), wind(6, { stable: STABLE_SLIGHT }))).toBe(RidgeState.Climb);
    expect(centre(uniform(0.3), wind(8, { stable: STABLE_STRONG }))).toBe(RidgeState.Stable);
    expect(centre(uniform(0.3), wind(6, { stable: STABLE_UNKNOWN }))).toBe(RidgeState.Climb);
    expect(centre(uniform(0.3), wind(6, { stable: STABLE_LOST }))).toBe(RidgeState.Unknown);
    expect(centre(uniform(0.3), wind(9, { stable: STABLE_LOST }))).toBe(RidgeState.Climb);
    expect(centre(uniform(-0.3), wind(5, { stable: STABLE_LOST }))).toBe(RidgeState.Lee);
    expect(centre(uniform(0.3, 0.5), wind(6))).toBe(RidgeState.Unknown);
  });

  it('leaves sea, flat ground, low relief and night clear, whatever the wind', () => {
    expect(centre(null, wind(12))).toBe(RidgeState.Clear);
    expect(centre('flat', wind(12, { stable: STABLE_STRONG }))).toBe(RidgeState.Clear);
    expect(centre(uniform(0.3, 0, 20), wind(12))).toBe(RidgeState.Clear);
    expect(centre(uniform(0.3), wind(6, { night: 1 }))).toBe(RidgeState.Clear);
  });

  it('reads an unbuilt tile beyond 70° unknown, with no ocean there to explain it', () => {
    expect(states(10, 500, 150, () => null, wind(6))[256 * TILE_PX + 256]).toBe(RidgeState.Unknown);
  });

  it('carries lee downwind five times the relief, the same at every zoom', () => {
    // Response tile 10/500/380 sinks along its west edge under a 6 m/s westerly; its pixels are about 60 m.
    const sink = uniform(0, 0, 200);
    for (let r = 0; r < 512; r++) for (let c = 0; c < 8; c++) sink.east[r * 512 + c] = -30;
    const tileAt: RidgeTileAt = (x, y) => x === 500 && y === 380 ? sink : 'flat';
    const z10 = states(10, 500, 380, tileAt, wind(6)), row = 256 * TILE_PX;
    expect([z10[row + 4], z10[row + 12]]).toEqual([RidgeState.Lee, RidgeState.Lee]);
    expect(z10[row + 40]).toBe(RidgeState.Clear); // beyond 1 km
    // The same ground at z11 (pixel 8 there is pixel 4 at z10) reads the same.
    expect(states(11, 1000, 760, tileAt, wind(6))[row + 8]).toBe(RidgeState.Lee);
  });

  it('reads lee seeded in the response tile west of the map tile', () => {
    const sink = uniform(0, 0, 200);
    for (let r = 0; r < 512; r++) for (let c = 504; c < 512; c++) sink.east[r * 512 + c] = -30;
    const tileAt: RidgeTileAt = (x, y) => x === 499 && y === 380 ? sink : 'flat';
    expect(states(10, 500, 380, tileAt, wind(6))[256 * TILE_PX + 4]).toBe(RidgeState.Lee);
  });
});
