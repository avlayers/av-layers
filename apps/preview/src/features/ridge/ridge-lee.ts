import type { RidgeTileAt, RidgeWind } from './ridge-render';
import {
  DESCENT_M, FACE_HEIGHT_M, FACE_SLOPE, LATTICE, LEE_CARRY, LEE_MAX_M, LEE_MIN_MPS, MODEL_GROUND, leeMargin, RidgeState, WAKE_DROP_M, WAKE_MAX_M
} from './ridge-rules';
import { ridgeMetres, RIDGE_SIZE } from './ridge-tile';

/** Split early to limit how far a downwind turn can move a wake. */
const BLOCK_ALIGNMENT = Math.cos(3 * Math.PI / 180);
export const MIN_ALIGNMENT = Math.cos(10 * Math.PI / 180);
// The smallest world-aligned block spans one z9 weather lattice cell.
const BLOCK = 128, MIN_BLOCK = RIDGE_SIZE / (LATTICE - 1);
const CELLS = RIDGE_SIZE / 2;
const cellMetres = (y: number) => 2 * ridgeMetres(Math.floor(y / CELLS));

/** Mean gradient of each 2×2 response cell, including the upwind margin. Read each plane once for all sweeps. */
function terrain(x: number, y: number, grid: number, tileAt: RidgeTileAt, wind: RidgeWind) {
  const margin = Math.ceil(LEE_MAX_M / Math.min(cellMetres(y), cellMetres(y + grid - 1)));
  const pad = leeMargin(wind, margin);
  const width = grid + pad.west + pad.east, height = grid + pad.north + pad.south;
  const east = new Float32Array(width * height), north = new Float32Array(width * height);
  for (let row = 0; row < height; row++) {
    const gy = y + row - pad.north;
    for (let col = 0; col < width;) {
      const gx = x + col - pad.west, tile = tileAt(Math.floor(gx / CELLS), Math.floor(gy / CELLS));
      const end = Math.min(width, col + CELLS - (gx & (CELLS - 1)));
      if (tile && typeof tile === 'object') {
        const e = tile.east, n = tile.north, scale = tile.step / 4;
        let k = 2 * ((gy & (CELLS - 1)) * RIDGE_SIZE + (gx & (CELLS - 1)));
        for (let j = col; j < end; j++, k += 2) {
          east[row * width + j] = (e[k]! + e[k + 1]! + e[k + RIDGE_SIZE]! + e[k + RIDGE_SIZE + 1]!) * scale;
          north[row * width + j] = (n[k]! + n[k + 1]! + n[k + RIDGE_SIZE]! + n[k + RIDGE_SIZE + 1]!) * scale;
        }
      } else if (tile === 'unknown') east.fill(NaN, row * width + col, row * width + end);
      col = end;
    }
  }
  const span = BLOCK + margin;
  return {
    east, north, width, pad, origin: pad.north * width + pad.west, mask: new Uint8Array(width * height),
    offsets: new Int16Array(span), cells: new Int32Array(span), heights: new Float64Array(span),
    ceiling: new Float64Array(span), expires: new Int16Array(span)
  };
}

/** Shelter on a global half-resolution z10 grid. Subdivide where the forecast turns within a block. */
export function leeMask(x: number, y: number, grid: number, tileAt: RidgeTileAt, wind: RidgeWind) {
  if (!wind.u.some((u, i) => u * u + wind.v[i]! ** 2 >= LEE_MIN_MPS ** 2)) return null;
  const field = terrain(x, y, grid, tileAt, wind), spacing = grid / (LATTICE - 1);
  const east = new Float32Array(LATTICE ** 2), north = new Float32Array(LATTICE ** 2);
  function block(bx: number, by: number, size: number, local = true): void {
    const half = size / 2, start = by / spacing * LATTICE + bx / spacing;
    const mid = start + half / spacing * (LATTICE + 1);
    // At z9 a final block's centre falls between its four corners.
    const centre = (a: Float32Array) => size === spacing
      ? (a[start]! + a[start + 1]! + a[start + LATTICE]! + a[start + LATTICE + 1]!) / 4 : a[mid]!;
    const u = local && (wind.stable[mid]! & MODEL_GROUND) ? NaN : centre(wind.u), v = centre(wind.v), speed = Math.hypot(u, v);
    let dx = u / speed, dy = -v / speed;
    let peak = 0, strongest = start, turns = false, recovered = false;
    for (let j = by; j <= by + size; j += spacing) for (let i = bx; i <= bx + size; i += spacing) {
      const k = j / spacing * LATTICE + i / spacing, e = wind.u[k]!, n = wind.v[k]!, s = Math.hypot(e, n);
      if (s >= LEE_MIN_MPS) {
        if (local && (wind.stable[k]! & MODEL_GROUND)) { recovered = true; continue; }
        if (s > peak) { peak = s; strongest = k; }
        if (!(e * dx - n * dy >= BLOCK_ALIGNMENT * s)) turns = true;
      }
    }
    // Keep the original sweep wherever local-height winds can cast a wake.
    if (!peak) {
      if (recovered) block(bx, by, size, false);
      return;
    }
    if (turns && half >= MIN_BLOCK) {
      block(bx, by, half, local); block(bx + half, by, half, local);
      block(bx, by + half, half, local); block(bx + half, by + half, half, local);
      return;
    }
    if (!speed) return;
    // A weak corner can turn an interpolated wind towards a side with no upwind padding.
    const { pad } = field;
    if (speed < LEE_MIN_MPS || (u > 0 && !pad.west) || (u < 0 && !pad.east) || (v > 0 && !pad.south) || (v < 0 && !pad.north)) {
      dx = wind.u[strongest]! / peak; dy = -wind.v[strongest]! / peak;
    }
    // The painter checks the local wind against the direction used for shelter in each lattice square.
    for (let j = by; j < by + size; j += spacing) for (let i = bx; i < bx + size; i += spacing) {
      const k = j / spacing * LATTICE + i / spacing;
      east[k] = dx; north[k] = -dy;
    }
    sweep(field, field.origin + by * field.width + bx, x + bx, y + by, size, dx, dy);
  }
  for (let by = 0; by < grid; by += BLOCK) for (let bx = 0; bx < grid; bx += BLOCK) block(bx, by, BLOCK);
  return { mask: field.mask, origin: field.origin, width: field.width, east, north };
}

/** March parallel lines downwind. Round the crosswind offset against the world origin so diagonal lines join. */
function sweep(field: ReturnType<typeof terrain>, origin: number, x: number, y: number, size: number, dx: number, dy: number): void {
  const { east, north, width, mask, offsets, cells, heights, ceiling, expires } = field;
  const across = Math.abs(dx) >= Math.abs(dy), major = across ? dx : dy, minor = across ? dy : dx;
  const sx = dx < 0 ? -1 : 1, sy = dy < 0 ? -1 : 1, col = sx > 0 ? 0 : size - 1, row = sy > 0 ? 0 : size - 1;
  const start = across ? sx * (x + col) : sy * (y + row), ratio = Math.abs(minor / major);
  const stepM = cellMetres(y) / Math.abs(major);
  const decay = stepM / LEE_CARRY, face = Math.floor(DESCENT_M / stepM), reach = Math.floor(WAKE_MAX_M / stepM), margin = face + reach;
  const span = margin + size;
  const along = across ? sx : sy * width, cross = across ? sy * width : sx;
  for (let i = 0; i < span; i++) {
    const shift = Math.round((start + i - margin) * ratio) - Math.round(start * ratio);
    offsets[i] = shift;
    cells[i] = origin + row * width + col + (i - margin) * along + shift * cross;
  }
  // As each line moves across the block both intersections move towards the start.
  let first = span - 1, end = span;
  for (let b = -offsets[first]!; b < size; b++) {
    while (first > margin && b + offsets[first - 1]! >= 0) first--;
    while (b + offsets[end - 1]! >= size) end--;
    let climb = 0, height = 0, crest = first - margin, steep = -face, head = 0, tail = 0, missing = -1;
    for (let i = first - margin; i < end; i++) {
      const cell = cells[i]! + b * cross;
      let slope = dx * east[cell]! - dy * north[cell]!;
      if (Number.isNaN(slope)) { missing = i + margin; head = tail; slope = 0; }
      // Integrate one uninterrupted descent. Bound the lookback on long faces.
      const rise = slope * stepM;
      let drop = 0;
      if (slope >= 0) {
        crest = i + 1; steep = -face;
        height += rise;
        climb = rise > 0 ? climb + rise : 0;
      } else {
        heights[i] = height;
        height += rise;
        climb = 0;
        if (slope <= -FACE_SLOPE) steep = i;
        if (steep > i - face) drop = heights[Math.max(crest, i - face + 1)]! - height;
      }
      // Add the common 1:5 descent to ground height so each wake has a constant ceiling.
      // Keep overlapping wakes highest first. Ground contact removes every ceiling it crosses.
      if (head < tail && expires[head]! < i) head++;
      if (drop >= WAKE_DROP_M) {
        const level = height + i * decay + drop;
        while (head < tail && ceiling[tail - 1]! <= level) tail--;
        ceiling[tail] = level; expires[tail++] = i + reach;
      } else {
        while (head < tail && ceiling[tail - 1]! <= height + i * decay) tail--;
      }
      if (i >= first) {
        if (head < tail || (slope <= -FACE_SLOPE && drop >= FACE_HEIGHT_M)) mask[cell] = RidgeState.Lee;
        else if (i <= missing) mask[cell] = RidgeState.Unknown;
        else if (climb >= FACE_HEIGHT_M) mask[cell] = RidgeState.Climb;
      }
    }
  }
}
