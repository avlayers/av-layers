/**
 * Paints one 512 px map tile of the Ridge Field from decoded response tiles and the hour's wind on a lattice over the
 * tile, by the rules in ridge-rules.ts.
 */
import { leeMask, MIN_ALIGNMENT } from './ridge-lee';
import {
  CLIFF_SLOPE, FACE_AVERAGE_M, FACE_SLOPE, CLIMB_COLOURS, hatchIndex, HIGHLIGHT, type RidgeImage, LATTICE, LEE_MIN_MPS, MODEL_GROUND, RELIEF_MIN_M, RidgeState, RIX_K, SINK_MPS,
  STABLE_LOST, STABLE_MAX_MPS, TILE_PX, TOO_STRONG_GUST_MPS, TOO_STRONG_MPS
} from './ridge-rules';
import { ridgeMetres, RIDGE_SIZE, RIDGE_ZOOM, type RidgeTile } from './ridge-tile';

/** The hour's wind over a map tile: `LATTICE`² points from its north-west corner to its south-east one, row-major. */
export interface RidgeWind {
  /** 50 m wind toward east and north (m/s); NaN where unknown. */
  readonly u: Float32Array; readonly v: Float32Array;
  /** 10 m gust (m/s); NaN where unknown. */
  readonly gust: Float32Array;
  /** Stable-air class (`STABLE_*`) with the optional `MODEL_GROUND` flag. */
  readonly stable: Uint8Array;
  /** 1 where the sun is down: the Field runs to sunset. */
  readonly night: Uint8Array;
}

/**
 * A response tile; `'flat'` where the build stored none (relief under 30 m), `'unknown'` where a stored one failed to
 * load, null where the build has none (sea, or unknown beyond 70°).
 */
export type RidgeTileAt = (x: number, y: number) => RidgeTile | 'flat' | 'unknown' | null;

function span(values: Float32Array, i: number) {
  const a = values[i]!, b = values[i + 1]!, c = values[i + LATTICE]!, d = values[i + LATTICE + 1]!;
  return Math.max(a, b, c, d) - Math.min(a, b, c, d);
}

/** Beyond this latitude the build's land inventory is unchecked, so where it built nothing reads unknown. */
const UNBUILT_CLEAR_LAT = 70;

/**
 * Palette indices for map tile `z/x/y` (z 9 … 11). `ramp` is a 256-entry RGBA lookup over 0 … `rampTopMps` of net climb.
 * `tileAt` should also answer the response tiles upwind of the map tile, within `LEE_MAX_M`, for lee across the seam.
 * `state`, when given, receives each pixel's `RidgeState`. Clip writes to the target image in tile-local coordinates
 * so wind, shelter and hatch phase are identical for every crop.
 */
export function renderRidgeTile(z: number, x: number, y: number, tileAt: RidgeTileAt, wind: RidgeWind, ramp: Uint8Array, rampTopMps: number, state?: Uint8Array,
  target?: { image: RidgeImage; drawX: number; drawY: number }) {
  const { drawX, drawY } = target ?? { drawX: 0, drawY: 0 };
  const width = target?.image.width ?? TILE_PX, height = target?.image.height ?? TILE_PX;
  const pixels = target?.image.data ?? new Uint8ClampedArray(TILE_PX * TILE_PX);
  const sample = target?.image.sample;
  const left = Math.max(0, -drawX), right = Math.min(TILE_PX, width - drawX);
  const scale = 2 ** (RIDGE_ZOOM - z), grid = TILE_PX * scale / 2;
  const lee = leeMask(x * grid, y * grid, grid, tileAt, wind);
  const polar = Math.abs(Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 0.5) / 2 ** z)))) > UNBUILT_CLEAR_LAT * Math.PI / 180;
  let lastRix = NaN, factor = 0;
  const uRow = new Float64Array(LATTICE), vRow = new Float64Array(LATTICE);
  const spacing = TILE_PX / (LATTICE - 1);
  for (let py = Math.max(0, -drawY); py < Math.min(TILE_PX, height - drawY); py++) {
    // Interpolate wind down the lattice once per row. Gust, stability and daylight use the nearest sample.
    const fy = (py + 0.5) / spacing, row = Math.floor(fy), mix = fy - row, nearest = Math.round(fy) * LATTICE;
    for (let j = 0; j < LATTICE; j++) {
      const a = row * LATTICE + j, b = a + LATTICE;
      uRow[j] = wind.u[a]! * (1 - mix) + wind.u[b]! * mix;
      vRow[j] = wind.v[a]! * (1 - mix) + wind.v[b]! * mix;
    }
    const gy = Math.floor((y * TILE_PX + py + 0.5) * scale), ty = gy >> 9, ly = gy & (RIDGE_SIZE - 1);
    const reach = FACE_AVERAGE_M / ridgeMetres(ty);
    const leeRow = lee ? lee.origin + ((gy >> 1) - y * grid) * lee.width - x * grid : 0;
    for (let col = Math.floor(left / spacing); col * spacing < right; col++) {
      const start = col * spacing, end = start + spacing;
      const x0 = (x * TILE_PX + start) * scale, tile = tileAt(x0 >> 9, ty);
      const u0 = uRow[col]!, v0 = vRow[col]!, du = (uRow[col + 1]! - u0) / spacing, dv = (vRow[col + 1]! - v0) / spacing;
      const cell = row * LATTICE + col, dx = lee?.east[cell] ?? 0, dy = lee?.north[cell] ?? 0;
      const m = wind.stable, estimated = (m[cell]! | m[cell + 1]! | m[cell + LATTICE]! | m[cell + LATTICE + 1]!) & MODEL_GROUND;
      // Opposed corners can cancel below the speed that triggers the shelter check.
      const conflict = estimated && span(wind.u, cell) ** 2 + span(wind.v, cell) ** 2 >= LEE_MIN_MPS ** 2;
      const major = Math.max(Math.abs(dx), Math.abs(dy));
      const upX = major ? -Math.round(dx / major) : 0, upY = major ? Math.round(dy / major) : 0;
      // Project the snapped neighbour's spacing onto the wind before averaging the segment.
      const weight = major ? 0.5 * Math.min(1, reach / (upY * dy - upX * dx)) : 0;
      for (let px = Math.max(left, start); px < Math.min(end, right); px++) {
        const i = (py + drawY) * width + px + drawX, gx = x0 + (((px - start + 0.5) * scale) | 0), lx = gx & (RIDGE_SIZE - 1);
        const u = u0 + du * (px - start + 0.5), v = v0 + dv * (px - start + 0.5);
        const near = nearest + col + (px - start < spacing / 2 ? 0 : 1);
        const speed = Math.sqrt(u * u + v * v), gust = wind.gust[near]!, stable = wind.stable[near]! & ~MODEL_GROUND;
        const shelter = lee && speed >= LEE_MIN_MPS ? lee.mask[leeRow + (gx >> 1)] : 0;
        const hilly = typeof tile === 'object' && tile !== null && tile.relief[(ly >> 2) * 128 + (lx >> 2)]! >= RELIEF_MIN_M;
        let s: RidgeState;
        if (wind.night[near] || (tile === null && !polar) || (tile === 'flat' && !shelter)) s = RidgeState.Clear;
        else if (tile === null || tile === 'unknown' || Number.isNaN(speed)) s = RidgeState.Unknown;
        else if (hilly && (speed >= TOO_STRONG_MPS || gust >= TOO_STRONG_GUST_MPS)) s = RidgeState.TooStrong;
        else if (hilly && (Number.isNaN(gust) || (estimated && (!stable || stable === STABLE_LOST)))) s = RidgeState.Unknown;
        else if (speed >= LEE_MIN_MPS && dx * u + dy * v < MIN_ALIGNMENT * speed) s = RidgeState.Unknown;
        else if (shelter === RidgeState.Lee || shelter === RidgeState.Unknown) s = shelter;
        else if (!hilly) s = RidgeState.Clear;
        else if (speed <= STABLE_MAX_MPS[stable]!) s = RidgeState.Stable;
        else if (conflict) s = RidgeState.Unknown;
        // Lost stability matters only in wind light enough for some class to hatch.
        else if (stable === STABLE_LOST && speed <= STABLE_MAX_MPS[STABLE_MAX_MPS.length - 1]!) s = RidgeState.Unknown;
        else {
          const t = tile as RidgeTile, k = ly * RIDGE_SIZE + lx, east = t.east[k]!, north = t.north[k]!;
          let lift = (u * east + v * north) * t.step;
          if ((east * east + north * north) * t.step * t.step > CLIFF_SLOPE * CLIFF_SLOPE) s = RidgeState.Unknown;
          // Reject shallow responses without sustained rise before looking up ruggedness.
          else if (lift <= FACE_SLOPE * speed && (shelter !== RidgeState.Climb || lift <= SINK_MPS)) s = RidgeState.Clear;
          else {
            const rix = t.rix[(ly >> 4) * 32 + (lx >> 4)]!;
            if (rix !== lastRix) { factor = Math.exp(-RIX_K * rix); lastRix = rix; }
            if (shelter === RidgeState.Climb && lift > FACE_SLOPE * speed) {
              const ax = lx + upX, ay = ly + upY;
              const up = (ax | ay) >>> 9 ? tileAt((gx + upX) >> 9, (gy + upY) >> 9) : t;
              if (up && typeof up === 'object') lift = faceMean(lift, speed, weight, up, (ay & 511) * RIDGE_SIZE + (ax & 511), u, v);
            }
            const net = factor * lift - SINK_MPS;
            const index = Math.min(255, (net / rampTopMps * 255 + 0.5) | 0);
            s = net > 0 && ramp[index * 4 + 3] ? RidgeState.Climb : RidgeState.Clear;
            if (s === RidgeState.Climb) {
              pixels[i] = Math.round(index * CLIMB_COLOURS / 255);
              if (sample?.index === i) sample.mps = net;
            }
          }
        }
        if (state) state[i] = s;
        if (s > RidgeState.Climb) pixels[i] = pattern(s, px, py);
      }
    }
  }
  return pixels;
}

// Average strengthening and weakening responses only along the same steep, rising face.
function faceMean(lift: number, speed: number, weight: number, up: RidgeTile, j: number, u: number, v: number): number {
  const east = up.east[j]!, north = up.north[j]!, prior = (u * east + v * north) * up.step;
  if (prior <= FACE_SLOPE * speed || (east * east + north * north) * up.step * up.step > CLIFF_SLOPE * CLIFF_SLOPE) return lift;
  // As the sweep starts, limit the correction to the response above its wind threshold.
  const limit = lift * (1 - LEE_MIN_MPS / speed);
  return lift + Math.max(-limit, Math.min(limit, weight * (prior - lift)));
}

/**
 * Distinct at 320 px: crossed two-tone diagonals (too strong, readable on light and dark maps), one diagonal (lee),
 * level lines (stable air), dots (unknown).
 */
function pattern(s: RidgeState, px: number, py: number): number {
  const d1 = (px + py) & 7, d2 = (px - py) & 7;
  const on = s === RidgeState.TooStrong ? d1 < 2 || d2 < 2
    : s === RidgeState.Lee ? d2 < 2
      : s === RidgeState.Stable ? py % 6 < 1
        : px % 6 < 2 && py % 6 < 2;
  return s === RidgeState.TooStrong && (d1 === 1 || d2 === 1) ? HIGHLIGHT : hatchIndex(s) + Number(on);
}
