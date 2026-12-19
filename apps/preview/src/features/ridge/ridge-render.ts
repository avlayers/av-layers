/**
 * Paints one 512 px map tile of the Ridge Field from decoded response tiles and the hour's wind on a lattice over the
 * tile, by the rules in ridge-rules.ts.
 */
import { HATCH, LATTICE, LEE_CARRY, LEE_MAX_M, LEE_MIN_MPS, LEE_WU, RidgeState, RIX_K, RIX_STEEP, SINK_MPS, STABLE_MAX_MPS, TILE_PX, TOO_STRONG_GUST_MPS, TOO_STRONG_MPS } from './ridge-rules';
import { RIDGE_SIZE, RIDGE_ZOOM, type RidgeTile } from './ridge-tile';

/** The hour's wind over a map tile: `LATTICE`² points from its north-west corner to its south-east one, row-major. */
export interface RidgeWind {
  /** 50 m wind toward east and north (m/s); NaN where unknown. */
  readonly u: Float32Array; readonly v: Float32Array;
  /** 10 m gust (m/s); NaN where unknown (no gust test). */
  readonly gust: Float32Array;
  /** Stable-air class (`STABLE_*`). */
  readonly stable: Uint8Array;
}

/** A response tile, `'flat'` for one the build did not store (relief under 30 m), or null where it built nothing. */
type RidgeTileAt = (x: number, y: number) => RidgeTile | 'flat' | null;

const EARTH_M = 40_075_016.686;
const LEE_GRID = 128;

/**
 * RGBA for map tile `z/x/y` (z 9 … 11). `ramp` is a 256-entry RGBA lookup over 0 … `rampTopMps` of net climb.
 * Returns the per-pixel state too, for the point readout.
 */
export function renderRidgeTile(z: number, x: number, y: number, tileAt: RidgeTileAt, wind: RidgeWind, ramp: Uint8Array, rampTopMps: number): { rgba: Uint8ClampedArray<ArrayBuffer>; state: Uint8Array } {
  const rgba = new Uint8ClampedArray(TILE_PX * TILE_PX * 4), state = new Uint8Array(TILE_PX * TILE_PX);
  const scale = 2 ** (RIDGE_ZOOM - z), latMid = tileLat(y + 0.5, z), pixelM = EARTH_M * Math.cos(latMid * Math.PI / 180) / (2 ** z * TILE_PX);
  const lee = leeMask(z, x, y, tileAt, wind, scale, pixelM);
  const at = { u: 0, v: 0, gust: 0, stable: 0 };
  for (let py = 0; py < TILE_PX; py++) for (let px = 0; px < TILE_PX; px++) {
    const i = py * TILE_PX + px, gx = (x * TILE_PX + px + 0.5) * scale, gy = (y * TILE_PX + py + 0.5) * scale;
    const tile = tileAt(Math.floor(gx / RIDGE_SIZE), Math.floor(gy / RIDGE_SIZE));
    windAt(wind, px, py, at);
    const speed = Math.hypot(at.u, at.v);
    let s: RidgeState;
    if (tile === null || Number.isNaN(speed)) s = RidgeState.NotModelled;
    else if (speed >= TOO_STRONG_MPS || at.gust >= TOO_STRONG_GUST_MPS) s = RidgeState.TooStrong;
    else if (lee[(py >> 2) * LEE_GRID + (px >> 2)] && speed >= LEE_MIN_MPS) s = RidgeState.Lee;
    else if (speed <= STABLE_MAX_MPS[at.stable]!) s = RidgeState.Stable;
    else if (tile === 'flat') s = RidgeState.Clear;
    else {
      const lx = Math.floor(gx) % RIDGE_SIZE, ly = Math.floor(gy) % RIDGE_SIZE, rix = tile.rix[(ly >> 4) * 32 + (lx >> 4)]!;
      if (rix > RIX_STEEP) s = RidgeState.NotModelled;
      else {
        const k = ly * RIDGE_SIZE + lx, net = Math.exp(-RIX_K * rix) * (at.u * tile.east[k]! + at.v * tile.north[k]!) * tile.step - SINK_MPS;
        s = net > 0 ? RidgeState.Climb : RidgeState.Clear;
        if (net > 0) { const r = Math.min(255, Math.round(net / rampTopMps * 255)) * 4; rgba.set(ramp.subarray(r, r + 4), i * 4); }
      }
    }
    state[i] = s;
    if (s > RidgeState.Climb) paintHatch(s, px, py, rgba, i * 4);
  }
  return { rgba, state };
}

/** Distinct at 320 px: crossed diagonals (too strong), one diagonal (lee), level lines (stable air), dots (not modelled). */
function paintHatch(s: RidgeState, px: number, py: number, out: Uint8ClampedArray, o: number): void {
  const on = s === RidgeState.TooStrong ? ((px + py) & 7) < 2 || ((px - py) & 7) < 2
    : s === RidgeState.Lee ? ((px - py) & 7) < 2
      : s === RidgeState.Stable ? py % 6 < 1
        : px % 6 < 2 && py % 6 < 2;
  const [r, g, b, a] = HATCH[s]!;
  out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = on ? a : Math.round(a * 0.2);
}

/** Bilinear lattice wind at tile pixel (px, py); the stable class and gust come from the nearest lattice point. */
function windAt(wind: RidgeWind, px: number, py: number, out: { u: number; v: number; gust: number; stable: number }): void {
  const fx = px / (TILE_PX - 1) * (LATTICE - 1), fy = py / (TILE_PX - 1) * (LATTICE - 1);
  const x0 = Math.min(LATTICE - 2, Math.floor(fx)), y0 = Math.min(LATTICE - 2, Math.floor(fy)), tx = fx - x0, ty = fy - y0;
  const a = y0 * LATTICE + x0, b = a + 1, c = a + LATTICE, d = c + 1;
  const mix = (p: Float32Array) => (p[a]! * (1 - tx) + p[b]! * tx) * (1 - ty) + (p[c]! * (1 - tx) + p[d]! * tx) * ty;
  out.u = mix(wind.u); out.v = mix(wind.v);
  const near = Math.round(fy) * LATTICE + Math.round(fx);
  out.gust = wind.gust[near]!; out.stable = wind.stable[near]!;
}

/**
 * Lee cells on a 128² grid over the map tile: a cell whose 4 × 4 pixels reach w/U ≤ `LEE_WU` seeds sink, carried
 * downwind `LEE_CARRY` × its relief up to `LEE_MAX_M`. The carry stays inside the map tile.
 */
function leeMask(z: number, x: number, y: number, tileAt: RidgeTileAt, wind: RidgeWind, scale: number, pixelM: number): Uint8Array {
  const mask = new Uint8Array(LEE_GRID * LEE_GRID), at = { u: 0, v: 0, gust: 0, stable: 0 }, cellM = pixelM * (TILE_PX / LEE_GRID);
  for (let cy = 0; cy < LEE_GRID; cy++) for (let cx = 0; cx < LEE_GRID; cx++) {
    windAt(wind, cx * 4 + 2, cy * 4 + 2, at);
    const speed = Math.hypot(at.u, at.v);
    if (!(speed >= LEE_MIN_MPS)) continue;
    let low = Infinity, relief = 0;
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
      const gx = (x * TILE_PX + cx * 4 + sx + 0.5) * scale, gy = (y * TILE_PX + cy * 4 + sy + 0.5) * scale;
      const tile = tileAt(Math.floor(gx / RIDGE_SIZE), Math.floor(gy / RIDGE_SIZE));
      if (!tile || tile === 'flat') continue;
      const lx = Math.floor(gx) % RIDGE_SIZE, ly = Math.floor(gy) % RIDGE_SIZE;
      low = Math.min(low, (at.u * tile.east[ly * RIDGE_SIZE + lx]! + at.v * tile.north[ly * RIDGE_SIZE + lx]!) * tile.step / speed);
      relief = Math.max(relief, tile.relief[(ly >> 2) * 128 + (lx >> 2)]!);
    }
    if (low > LEE_WU) continue;
    // Map rows run south: a wind toward north moves up the grid.
    const steps = Math.min(LEE_CARRY * relief, LEE_MAX_M) / cellM, dx = at.u / speed, dy = -at.v / speed;
    for (let s = 0; s <= steps; s++) {
      const mx = Math.round(cx + dx * s), my = Math.round(cy + dy * s);
      if (mx < 0 || my < 0 || mx >= LEE_GRID || my >= LEE_GRID) break;
      mask[my * LEE_GRID + mx] = 1;
    }
  }
  return mask;
}

const tileLat = (row: number, z: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * row / 2 ** z))) * 180 / Math.PI;
