import { describe, expect, it } from 'vitest';
import { STABLE_NONE, STABLE_SLIGHT, STABLE_STRONG, STABLE_UNKNOWN } from '@av/contracts/wind-data';
import { rgba } from '../../layers/bands';
import { scalarLayer } from '../../layers/registry';
import { sampleStops } from '../../themes/palette';
import { ridgeLegend } from './ridge-key';
import { RIDGE_STOPS } from './ridge-status';
import { renderRidgeTile, type RidgeTileAt, type RidgeWind } from './ridge-render';
import { colourRidge, ridgePalette, LATTICE, RidgeState, STABLE_LOST, TILE_PX } from './ridge-rules';
import type { RidgeTile } from './ridge-tile';

const uniform = (east: number, rix = 0, relief = 300): RidgeTile => ({ x: 0, y: 0, step: 0.01, east: new Int8Array(512 * 512).fill(east * 100), north: new Int8Array(512 * 512), relief: new Float32Array(128 * 128).fill(relief), rix: new Float32Array(32 * 32).fill(rix) });
const wind = (u: number, { gust = 0, stable = STABLE_NONE, v = 0, night = 0 } = {}): RidgeWind => {
  const n = LATTICE * LATTICE;
  return { u: new Float32Array(n).fill(u), v: new Float32Array(n).fill(v), gust: new Float32Array(n).fill(gust), stable: new Uint8Array(n).fill(stable), night: new Uint8Array(n).fill(night) };
};
const ramp = new Uint8Array(1024);
for (let i = 0; i < 256; i++) sampleStops(RIDGE_STOPS, i * 5 / 255, ramp, i * 4);

/** Eastward slopes in percent over half-open column ranges, about 57 m per column at z10/500/380. */
function profile(...slopes: [number, number, number][]): RidgeTile {
  const tile = uniform(0, 0, 700);
  for (let row = 0; row < 512; row++) for (const [from, to, grade] of slopes) {
    tile.east.fill(grade, row * 512 + from, row * 512 + to);
  }
  return tile;
}

const states = (z: number, x: number, y: number, tileAt: RidgeTileAt, w: RidgeWind) => {
  const state = new Uint8Array(TILE_PX * TILE_PX);
  renderRidgeTile(z, x, y, tileAt, w, ramp, 5, state);
  return state;
};
/** State at the centre of map tile 10/500/380, over one response tile. */
const centre = (tile: ReturnType<RidgeTileAt>, w: RidgeWind) => {
  const state = new Uint8Array(1), image = { width: 1, height: 1, data: new Uint8ClampedArray(1) };
  renderRidgeTile(10, 500, 380, () => tile, w, ramp, 5, state, { image, drawX: -256, drawY: -256 });
  return state[0];
};

describe('renderRidgeTile', () => {
  it('clips both sides of a tile seam without moving a single hatch or wind sample', () => {
    const width = 89, height = 53, data = new Uint8ClampedArray(width * height);
    const image = { width, height, data }, expected = data.slice();
    const tile = profile([0, 17, 35], [457, 487, -38], [488, 512, 32]), w = wind(7);
    for (const [x, drawX] of [[500, -471], [501, 41]] as const) {
      const full = renderRidgeTile(10, x, 380, () => tile, w, ramp, 5);
      renderRidgeTile(10, x, 380, () => tile, w, ramp, 5, undefined, { image, drawX, drawY: -95 });
      for (let row = 0; row < height; row++) {
        const left = Math.max(0, drawX), right = Math.min(width, drawX + 512);
        const start = (row + 95) * 512 - drawX;
        expected.set(full.subarray(start + left, start + right), row * width + left);
      }
    }
    expect(expected.some(Boolean)).toBe(true);
    expect(data).toEqual(expected);
  });

  it('attenuates by regional ruggedness but flags only the local cliff', () => {
    expect(centre(uniform(0.3), wind(3))).toBe(RidgeState.Clear);
    expect(centre(uniform(0.3, 0.3), wind(6))).toBe(RidgeState.Climb);
    expect(centre(uniform(0.3, 0.66), wind(6))).toBe(RidgeState.Clear);
    expect(centre(uniform(0.3, 0.66), wind(7))).toBe(RidgeState.Climb);
    const cliff = uniform(0.7);
    cliff.north[256 * 512 + 256] = 60;
    expect(centre(cliff, wind(6))).toBe(RidgeState.Unknown);
  });

  it('shows light net climb on the key and map, keeping the thermal colours above it', () => {
    const tile = uniform(0.25), state = new Uint8Array(512 ** 2);
    const image = colourRidge(renderRidgeTile(10, 500, 380, () => tile, wind(4.4), ramp, 5, state), ridgePalette(ramp, true), new Uint8ClampedArray(state.length * 4));
    expect(state[0]).toBe(RidgeState.Climb); // 1.1 m/s up, 1 m/s sink
    expect(image[3]).toBeGreaterThan(0);
    expect(centre(tile, wind(4.1))).toBe(RidgeState.Clear);
    const colour = new Uint8Array(4);
    sampleStops(RIDGE_STOPS, 0.1, colour);
    expect(ridgeLegend('metric', false).stops[0]!.color).toBe(rgba([...colour]));
    expect(Math.abs(colour[3]! - image[3]!)).toBeLessThan(6);
    for (const value of [0.6, 1, 2.5, 5]) {
      sampleStops(RIDGE_STOPS, value, colour);
      const thermal = new Uint8Array(4);
      sampleStops(scalarLayer('thermal-velocity')!.stops.stone, value, thermal);
      expect(colour).toEqual(thermal);
    }
  });

  it('hides hazard ink while keeping exclusions, climb colours and unknown dots', () => {
    const tile = profile([0, 512, 35], [120, 130, -40]);
    const w = wind(6);
    for (let k = 0; k < w.u.length; k++) {
      if (k % LATTICE === 1) w.gust[k] = 15;
      if (k % LATTICE === 2) w.stable[k] = STABLE_STRONG;
      if (k % LATTICE === 3) w.gust[k] = NaN;
    }
    const state = new Uint8Array(TILE_PX ** 2);
    const indices = renderRidgeTile(10, 500, 380, () => tile, w, ramp, 5, state);
    const on = colourRidge(indices, ridgePalette(ramp, true), new Uint8ClampedArray(indices.length * 4));
    const off = colourRidge(indices, ridgePalette(ramp, false), new Uint8ClampedArray(indices.length * 4));
    expect([32, 64, 96, 130, 300].map(i => state[i])).toEqual([RidgeState.TooStrong, RidgeState.Stable, RidgeState.Unknown, RidgeState.Lee, RidgeState.Climb]);
    for (const x of [32, 64, 96, 130, 300]) {
      const image = { width: 1, height: 1, data: new Uint8ClampedArray(1), sample: { index: 0, mps: null } };
      renderRidgeTile(10, 500, 380, () => tile, w, ramp, 5, undefined, { image, drawX: -x, drawY: 0 });
      expect(image.data[0]).toBe(indices[x]);
      expect(image.sample.mps).toEqual(x === 300 ? expect.closeTo(1.1) : null);
    }
    for (const i of [32, 64, 130]) {
      expect(on[i * 4 + 3]).toBeGreaterThan(0);
      expect(off[i * 4 + 3]).toBe(0);
    }
    for (const i of [96, 300]) expect(off.slice(i * 4, i * 4 + 4)).toEqual(on.slice(i * 4, i * 4 + 4));
    expect(ridgeLegend('metric', false).marks?.map(mark => mark.label)).toEqual(['unknown']);
  });

  it('averages a rising shoulder at Woodstock and stops before the back slope', () => {
    // Woodstock, RRFS 2026-12-21 20Z. Launch w/U tapers over a sustained NW face.
    const tile = uniform(0.3, 0.278), w = wind(4.28, { v: -2.3, gust: 6.5 });
    const k = 256 * TILE_PX + 256;
    tile.east[k] = 21; tile.north[k] = -17;
    tile.east[k - TILE_PX - 1] = 31; tile.north[k - TILE_PX - 1] = -30;
    tile.east[k + TILE_PX + 1] = -5; tile.north[k + TILE_PX + 1] = 6;
    const line = states(10, 288, 391, () => tile, w);
    expect(line[k]).toBe(RidgeState.Climb);
    expect(line[k + TILE_PX + 1]).toBe(RidgeState.Clear);
    tile.east[k - TILE_PX - 1] = 90;
    expect(centre(tile, w)).toBe(RidgeState.Clear);
  });

  it('keeps an exposed face visible as wind crosses the sweep threshold', () => {
    const tile = profile([0, 512, 19], [256, 257, 29]);
    for (const speed of [4.16, 4.17, 4.3, 5]) expect(centre(tile, wind(speed))).toBe(RidgeState.Climb);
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

  it('filters canopy steps and confines a 30 m descent inside 700 m regional relief to its face', () => {
    const tile = profile([8, 10, 14], [20, 26, 14], [30, 32, -27], [70, 76, 30]);
    const line = states(10, 500, 380, () => tile, wind(9));
    expect(line[9]).toBe(RidgeState.Clear);
    expect(line[25]).toBe(RidgeState.Climb);
    expect(line[31]).toBe(RidgeState.Lee);
    expect(line[33]).toBe(RidgeState.Clear);
    expect(line[71]).toBe(RidgeState.Climb);
  });

  it('keeps the lower inner slope in lee until it breaks through, then discards the old wake', () => {
    // The first face drops ~230 m. The next rises ~46 m per cell as the ceiling falls ~23 m per cell.
    const tile = profile([40, 50, -40], [50, 62, 40], [62, 68, -16]);
    const line = states(10, 500, 380, () => tile, wind(6));
    expect(line[51]).toBe(RidgeState.Lee);
    expect(line[55]).toBe(RidgeState.Lee);
    expect(line[57]).toBe(RidgeState.Climb);
    expect(line[67]).toBe(RidgeState.Clear);
  });

  it('starts the 1:5 decay at the foot of a shallow lee face and limits a very deep wake', () => {
    const tile = profile([40, 54, -19], [250, 282, -100]);
    const line = states(10, 500, 380, () => tile, wind(7));
    expect(line[61]).toBe(RidgeState.Lee);
    expect(line[69]).toBe(RidgeState.Clear);
    expect(line[381]).toBe(RidgeState.Lee);
    expect(line[393]).toBe(RidgeState.Clear);
  });

  it('preserves an oblique wake across a response tile seam and all three map zooms', () => {
    const west = profile([504, 512, -40]), east = profile([6, 18, 30]);
    const tileAt: RidgeTileAt = x => x === 500 ? west : x === 501 ? east : 'flat';
    const w = wind(6, { v: 3 });
    const overview = states(9, 250, 190, tileAt, w), native = states(10, 501, 380, tileAt, w);
    const detail = states(11, 1002, 760, tileAt, w);
    expect(native[3]).toBe(RidgeState.Lee);
    expect(native[17]).toBe(RidgeState.Climb);
    for (let col = 1; col < 35; col += 2) {
      const expected = native[129 * 512 + col];
      expect(overview[64 * 512 + 256 + (col >> 1)]).toBe(expected);
      expect(detail[258 * 512 + 2 * col]).toBe(expected);
    }
  });

  it('keeps the newer wake after a taller one expires', () => {
    const tile = profile([40, 72, -100], [158, 170, -40], [178, 186, 30]);
    const line = states(10, 500, 380, () => tile, wind(7));
    expect(line[179]).toBe(RidgeState.Lee);
    expect(line[185]).toBe(RidgeState.Climb);
  });

  it('keeps the same sweep over a turning wind at all three zooms', () => {
    for (const [u, foot] of [[5, 12], [4.1, 28]] as const) {
      const tile = profile([foot, 48, 35]);
      tile.north.fill(-70);
      for (let i = 0; i < TILE_PX; i++) tile.north.fill(0, i * TILE_PX + foot, i * TILE_PX + 48);
      const tileAt: RidgeTileAt = x => x === 500 ? tile : 'flat';
      for (const z of [9, 10, 11]) {
        const scale = 2 ** (z - 10), w = wind(u), k = foot * scale;
        // Northward component grows by 1 m/s every 64 terrain pixels.
        for (let i = 0; i < w.v.length; i++) w.v[i] = 0.5 + Math.min(4, (i % LATTICE) / (2 * scale));
        expect(states(z, 500 * scale, 380 * scale, tileAt, w)[k * TILE_PX + k]).toBe(RidgeState.Climb);
      }
    }
  });

  it('keeps the lower slope in lee when the wind turns 4° farther downwind', () => {
    const tile = profile([56, 64, -20], [64, 72, 35]), w = wind(6);
    tile.north.fill(30);
    // The wind stays due east through pixel 96. At pixel 128 the turn flattens the projected drop to 0.179.
    for (let k = 4; k < w.v.length; k += LATTICE) w.v[k] = 6 * Math.tan(4 * Math.PI / 180);
    expect(states(10, 500, 380, () => tile, w)[64]).toBe(RidgeState.Lee);
  });

  it('never shows climb in a wake when only the wind farther downwind turns', () => {
    const tile = profile([56, 64, -20], [64, 72, 35]), w = wind(6);
    expect(states(10, 500, 380, () => tile, w)[64]).toBe(RidgeState.Lee);
    // At pixel 96 the wind turns 27°. The wind over the drop is unchanged.
    for (let k = 3; k < w.u.length; k += LATTICE) { w.u[k] = 5.35; w.v[k] = 2.72; }
    expect(states(10, 500, 380, () => tile, w)[64]).toBe(RidgeState.Unknown);
  });

  it('keeps a weak crosswind from wrapping a z9 sweep into the opposite margin', () => {
    const tile = uniform(0), w = wind(-5, { v: 4 });
    tile.north.fill(30);
    for (let k = 0; k < w.u.length; k += LATTICE) {
      w.u[k] = 0; w.v[k] = 5;
      w.u[k + 1] = 0.5; w.v[k + 1] = 3.8; // Too light to request terrain to the west.
    }
    expect(states(9, 250, 190, x => x === 502 ? 'unknown' : tile, w)[0]).toBe(RidgeState.Climb);
  });

  it('withholds climb where the wind turns across the shelter calculation', () => {
    const west = profile([502, 512, -40]), east = profile([0, 8, 30]);
    const w = wind(0, { v: 6 });
    for (let i = 0; i < w.u.length; i += LATTICE) { w.u[i] = 6; w.v[i] = 0; }
    const line = states(10, 500, 380, x => x === 499 ? west : east, w);
    expect(line[0]).toBe(RidgeState.Unknown);
  });

  it('withholds climb when a failed upwind tile may hide a wake', () => {
    const tile = uniform(0.3);
    const line = states(10, 500, 380, x => x === 499 ? 'unknown' : tile, wind(6));
    expect(line[1]).toBe(RidgeState.Unknown);
    expect(line[200]).toBe(RidgeState.Climb);
  });

  it('still checks shelter beside a gap in the wind lattice', () => {
    const w = wind(6), tile = profile([8, 16, -40], [16, 24, 30]);
    w.u[4 * LATTICE + 4] = NaN;
    const line = states(10, 500, 380, () => tile, w);
    expect(line[17]).toBe(RidgeState.Lee);
    expect(line[128 * 512 + 128]).toBe(RidgeState.Unknown);
  });
});

describe('close-up Ridge', () => {
  function crop(base: RidgeTile, detail: RidgeTile, w: RidgeWind, x = 1000, y = 760) {
    const state = new Uint8Array(4), sample = { index: 1, mps: null };
    const image = { width: 2, height: 2, data: new Uint8ClampedArray(4), sample };
    renderRidgeTile(11, x, y, () => base, w, ramp, 5, state, { image, drawX: -130, drawY: -242, detail });
    return { state: [...state], pixels: [...image.data], mps: sample.mps };
  }

  it('samples four distinct pixels at the same clipped offset in each quadrant', () => {
    const base = uniform(0.3), detail = uniform(0);
    detail.east.set([25, 35], 242 * 512 + 130);
    detail.east.set([45, 55], 243 * 512 + 130);
    for (const x of [1000, 1001]) for (const y of [760, 761]) {
      const { state, pixels, mps } = crop(base, detail, wind(6), x, y);
      expect(state).toEqual(Array(4).fill(RidgeState.Climb));
      expect(new Set(pixels).size).toBe(4);
      expect(mps).toBeCloseTo(1.1);
    }
  });

  it('keeps the 50 m face adjustment on the original grid', () => {
    const base = uniform(0.3);
    base.east[121 * 512 + 64] = 50;
    const coarse = crop(base, uniform(0.3), wind(6));
    expect(coarse.mps).toBeGreaterThan(0.8);
    expect(crop(base, uniform(0.35), wind(6)).mps).toBeCloseTo(Number(coarse.mps) + 0.3);
  });

  it('keeps the coarser hazard gates and checks both slopes for cliffs and isolated rise', () => {
    const strong = uniform(0.35), cliff = uniform(0.95);
    const isolated = uniform(0);
    isolated.east[121 * 512 + 65] = 12;
    for (const [base, fine, w, expected] of [
      [strong, strong, wind(6, { gust: 15 }), RidgeState.TooStrong],
      [strong, strong, wind(6, { gust: NaN }), RidgeState.Unknown],
      [strong, strong, wind(6, { stable: STABLE_STRONG }), RidgeState.Stable],
      [strong, strong, wind(6, { night: 1 }), RidgeState.Clear],
      [uniform(-0.3), strong, wind(6), RidgeState.Lee],
      [strong, uniform(-0.3), wind(6), RidgeState.Clear],
      [cliff, strong, wind(6), RidgeState.Unknown],
      [strong, cliff, wind(6), RidgeState.Unknown],
      [uniform(0.3, 0, 20), strong, wind(6), RidgeState.Clear],
      [isolated, uniform(0.21), wind(8), RidgeState.Clear],
      [strong, uniform(0.12), wind(8), RidgeState.Clear]
    ] as const) {
      const { state, mps } = crop(base, fine, w);
      expect(state).toEqual(Array(4).fill(expected));
      expect(mps).toBeNull();
    }
  });
});
