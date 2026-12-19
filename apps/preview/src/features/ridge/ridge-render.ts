/**
 * Paints one 512 px map tile of the Ridge Field from decoded response tiles and the hour's wind on a lattice over the
 * tile, by the rules in ridge-rules.ts.
 */
import { HATCH, LATTICE, LEE_CARRY, LEE_MAX_M, LEE_MIN_MPS, LEE_WU, RELIEF_MIN_M, RidgeState, RIX_K, RIX_STEEP, SINK_MPS, STABLE_MAX_MPS, TILE_PX, TOO_STRONG_GUST_MPS, TOO_STRONG_MPS } from './ridge-rules';
import { RIDGE_SIZE, RIDGE_ZOOM, type RidgeTile } from './ridge-tile';

/** The hour's wind over a map tile: `LATTICE`² points from its north-west corner to its south-east one, row-major. */
export interface RidgeWind {
  /** 50 m wind toward east and north (m/s); NaN where unknown. */
  readonly u: Float32Array; readonly v: Float32Array;
  /** 10 m gust (m/s); NaN where unknown. */
  readonly gust: Float32Array;
  /** Stable-air class (`STABLE_*`). */
  readonly stable: Uint8Array;
  /** 1 where the sun is down: the Field runs to sunset. */
  readonly night: Uint8Array;
}

/**
 * A response tile; `'flat'` where the build stored none (relief under 30 m), `'unknown'` where a stored one failed to
 * load, null where the build has none (sea).
 */
export type RidgeTileAt = (x: number, y: number) => RidgeTile | 'flat' | 'unknown' | null;

const EARTH_M = 40_075_016.686;
const LEE_GRID = 128, CELL_PX = TILE_PX / LEE_GRID;

/**
 * RGBA for map tile `z/x/y` (z 9 … 11). `ramp` is a 256-entry RGBA lookup over 0 … `rampTopMps` of net climb.
 * `tileAt` should also answer the response tiles upwind of the map tile, within `LEE_MAX_M`, for lee across the seam.
 * `state`, when given, receives each pixel's `RidgeState`.
 */
export function renderRidgeTile(z: number, x: number, y: number, tileAt: RidgeTileAt, wind: RidgeWind, ramp: Uint8Array, rampTopMps: number, state?: Uint8Array): Uint8ClampedArray<ArrayBuffer> {
  const rgba = new Uint8ClampedArray(TILE_PX * TILE_PX * 4);
  const scale = 2 ** (RIDGE_ZOOM - z), latMid = tileLat(y + 0.5, z), pixelM = EARTH_M * Math.cos(latMid * Math.PI / 180) / (2 ** z * TILE_PX);
  const lee = leeMask(x, y, tileAt, wind, scale, pixelM);
  const at = { u: 0, v: 0, gust: 0, stable: 0, night: 0 };
  for (let py = 0; py < TILE_PX; py++) for (let px = 0; px < TILE_PX; px++) {
    const i = py * TILE_PX + px, gx = (x * TILE_PX + px + 0.5) * scale, gy = (y * TILE_PX + py + 0.5) * scale;
    const tile = tileAt(Math.floor(gx / RIDGE_SIZE), Math.floor(gy / RIDGE_SIZE)), inLee = lee[(py >> 2) * LEE_GRID + (px >> 2)] === 1;
    windAt(wind, px, py, at);
    const speed = Math.hypot(at.u, at.v), lx = Math.floor(gx) % RIDGE_SIZE, ly = Math.floor(gy) % RIDGE_SIZE;
    const hilly = typeof tile === 'object' && tile !== null && tile.relief[(ly >> 2) * 128 + (lx >> 2)]! >= RELIEF_MIN_M;
    let s: RidgeState;
    if (at.night || tile === null || (tile === 'flat' && !inLee)) s = RidgeState.Clear;
    else if (tile === 'unknown' || Number.isNaN(speed)) s = RidgeState.Unknown;
    else if (hilly && (speed >= TOO_STRONG_MPS || at.gust >= TOO_STRONG_GUST_MPS)) s = RidgeState.TooStrong;
    else if (hilly && Number.isNaN(at.gust)) s = RidgeState.Unknown;
    else if (inLee && speed >= LEE_MIN_MPS) s = RidgeState.Lee;
    else if (!hilly) s = RidgeState.Clear;
    else if (speed <= STABLE_MAX_MPS[at.stable]!) s = RidgeState.Stable;
    else {
      const t = tile as RidgeTile, rix = t.rix[(ly >> 4) * 32 + (lx >> 4)]!;
      if (rix > RIX_STEEP) s = RidgeState.Unknown;
      else {
        const k = ly * RIDGE_SIZE + lx, net = Math.exp(-RIX_K * rix) * (at.u * t.east[k]! + at.v * t.north[k]!) * t.step - SINK_MPS;
        s = net > 0 ? RidgeState.Climb : RidgeState.Clear;
        if (net > 0) { const r = Math.min(255, Math.round(net / rampTopMps * 255)) * 4; rgba.set(ramp.subarray(r, r + 4), i * 4); }
      }
    }
    if (state) state[i] = s;
    if (s > RidgeState.Climb) paintHatch(s, px, py, rgba, i * 4);
  }
  return rgba;
}

/**
 * Distinct at 320 px: crossed two-tone diagonals (too strong, readable on light and dark maps), one diagonal (lee),
 * level lines (stable air), dots (unknown).
 */
function paintHatch(s: RidgeState, px: number, py: number, out: Uint8ClampedArray, o: number): void {
  const d1 = (px + py) & 7, d2 = (px - py) & 7;
  const on = s === RidgeState.TooStrong ? d1 < 2 || d2 < 2
    : s === RidgeState.Lee ? d2 < 2
      : s === RidgeState.Stable ? py % 6 < 1
        : px % 6 < 2 && py % 6 < 2;
  const [r, g, b, a] = s === RidgeState.TooStrong && (d1 === 1 || d2 === 1) ? TOO_STRONG_LIGHT : HATCH[s]!;
  out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = on ? a : Math.round(a * 0.2);
}
const TOO_STRONG_LIGHT = [255, 255, 255, 230] as const;

/**
 * Bilinear lattice wind at tile pixel (px, py), held at the tile's edge outside it; the stable class, gust and night
 * come from the nearest lattice point.
 */
function windAt(wind: RidgeWind, px: number, py: number, out: { u: number; v: number; gust: number; stable: number; night: number }): void {
  const lattice = (p: number) => Math.min(LATTICE - 1, Math.max(0, (p + 0.5) / TILE_PX * (LATTICE - 1)));
  const fx = lattice(px), fy = lattice(py);
  const x0 = Math.min(LATTICE - 2, Math.floor(fx)), y0 = Math.min(LATTICE - 2, Math.floor(fy)), tx = fx - x0, ty = fy - y0;
  const a = y0 * LATTICE + x0, b = a + 1, c = a + LATTICE, d = c + 1;
  const mix = (p: Float32Array) => (p[a]! * (1 - tx) + p[b]! * tx) * (1 - ty) + (p[c]! * (1 - tx) + p[d]! * tx) * ty;
  out.u = mix(wind.u); out.v = mix(wind.v);
  const near = Math.round(fy) * LATTICE + Math.round(fx);
  out.gust = wind.gust[near]!; out.stable = wind.stable[near]!; out.night = wind.night[near]!;
}

/**
 * Lee cells on a 128² grid over the map tile: a cell whose 4 × 4 pixels reach w/U ≤ `LEE_WU` seeds sink, carried
 * downwind `LEE_CARRY` × its relief up to `LEE_MAX_M`. Seeds come from a margin one carry deep around the tile, so lee
 * crosses map tile seams and reads the same at every zoom.
 */
function leeMask(x: number, y: number, tileAt: RidgeTileAt, wind: RidgeWind, scale: number, pixelM: number): Uint8Array {
  const mask = new Uint8Array(LEE_GRID * LEE_GRID), at = { u: 0, v: 0, gust: 0, stable: 0, night: 0 }, cellM = pixelM * CELL_PX;
  const margin = Math.ceil(LEE_MAX_M / cellM);
  for (let cy = -margin; cy < LEE_GRID + margin; cy++) for (let cx = -margin; cx < LEE_GRID + margin; cx++) {
    windAt(wind, cx * CELL_PX + 2, cy * CELL_PX + 2, at);
    const speed = Math.hypot(at.u, at.v);
    if (!(speed >= LEE_MIN_MPS)) continue;
    // The carry runs downwind: a seed whose path cannot reach the tile is skipped before its pixels are read.
    const steps = LEE_MAX_M / cellM, dx = at.u / speed, dy = -at.v / speed;
    if (!reaches(cx, cy, cx + dx * steps, cy + dy * steps)) continue;
    let low = Infinity, relief = 0;
    for (let sy = 0; sy < CELL_PX; sy++) for (let sx = 0; sx < CELL_PX; sx++) {
      const gx = (x * TILE_PX + cx * CELL_PX + sx + 0.5) * scale, gy = (y * TILE_PX + cy * CELL_PX + sy + 0.5) * scale;
      const tile = tileAt(Math.floor(gx / RIDGE_SIZE), Math.floor(gy / RIDGE_SIZE));
      if (typeof tile !== 'object' || tile === null) continue;
      const lx = Math.floor(gx) % RIDGE_SIZE, ly = Math.floor(gy) % RIDGE_SIZE;
      low = Math.min(low, (at.u * tile.east[ly * RIDGE_SIZE + lx]! + at.v * tile.north[ly * RIDGE_SIZE + lx]!) * tile.step / speed);
      relief = Math.max(relief, tile.relief[(ly >> 2) * 128 + (lx >> 2)]!);
    }
    if (low > LEE_WU) continue;
    // Map rows run south: a wind toward north moves up the grid.
    const carry = Math.min(LEE_CARRY * relief, LEE_MAX_M) / cellM;
    for (let s = 0; s <= carry; s++) {
      const mx = Math.round(cx + dx * s), my = Math.round(cy + dy * s);
      if (mx >= 0 && my >= 0 && mx < LEE_GRID && my < LEE_GRID) mask[my * LEE_GRID + mx] = 1;
    }
  }
  return mask;
}

/** Whether the segment's bounding box meets the grid. */
const reaches = (x0: number, y0: number, x1: number, y1: number) =>
  Math.max(x0, x1) >= -0.5 && Math.min(x0, x1) < LEE_GRID - 0.5 && Math.max(y0, y1) >= -0.5 && Math.min(y0, y1) < LEE_GRID - 0.5;

const tileLat = (row: number, z: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * row / 2 ** z))) * 180 / Math.PI;
