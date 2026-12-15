import { FACING_SHARE } from '../sites/site-facing';
import { sampleWind, type WindField } from './glide-wind';

const departureM = 80;

export interface Settings {
  /** Height above the centre cell. */
  extraM: number;
  ratio: number;
  speedKmh: number;
  extraSinkMs?: number;
}

export function sinkMs(settings: Settings) {
  return settings.speedKmh / 3.6 / settings.ratio + (settings.extraSinkMs ?? 0);
}

interface GlideInput extends Settings {
  /** Odd square of terrain in m MSL, north first. NaN blocks flight. */
  ground: Float32Array;
  size: number;
  stepM: number;
  eastMs: number;
  northMs: number;
  field?: WindField;
  /** Launch offset within the cached wind field, metres east and south. */
  windX?: number;
  windY?: number;
}

/** Highest retained arrival in m AGL (NaN outside reach) and predecessor indices (−1 at launch or outside). */
export function solveGlide(input: GlideInput, stopAt?: number) {
  const { ground, size, extraM, stepM, field, windX = 0, windY = 0 } = input;
  const arrival = new Float32Array(ground.length).fill(NaN);
  const parent = new Int32Array(ground.length).fill(-1);
  const result: { arrival: Float32Array; parent: Int32Array; missingWind?: boolean } = { arrival, parent };
  const start = ground.length >> 1, startM = ground[start] + extraM;
  if (!Number.isFinite(startM)) return result;

  const speed = input.speedKmh / 3.6, wind = { eastMs: 0, northMs: 0 };
  const sink = sinkMs(input);
  const { moves, departures } = headings(input, speed, sink);
  if (!departures.length) {
    arrival[start] = extraM;
    return result;
  }
  // Even the strongest tailwind must cost more than one band, so no move stays in the current band.
  const bandM = 0.99 * (field ? stepM * sink / (speed + field.maxWindMs) : Math.min(...moves.map(move => move.drop)));
  const bands: number[][] = [[start]];
  const loss = new Float64Array(ground.length).fill(Infinity);
  loss[start] = 0;
  for (let band = 0; band < bands.length; band++) {
    if (!bands[band]) continue;
    for (const from of bands[band]) {
      if (arrival[from] >= 0) continue;
      const current = loss[from], altitude = startM - current, x = from % size;
      const edge = x < 2 || x >= size - 2 || from < size * 2 || from >= ground.length - size * 2;
      const agl = altitude - ground[from];
      if (field && !sampleWind(field, windX + (x - (size >> 1)) * stepM,
        windY + (Math.floor(from / size) - (size >> 1)) * stepM, agl, wind)) {
        result.missingWind = true;
        parent[from] = -1;
        if (from === start) arrival[start] = extraM;
        if (from === stopAt) return result;
        continue;
      }
      arrival[from] = agl;
      if (from === stopAt) return result;
      const leaving = from === start || (stepM < departureM && parent[from] === start &&
        Math.hypot(x - (size >> 1), Math.floor(from / size) - (size >> 1)) * stepM < departureM);
      for (const move of leaving ? departures : moves) {
        const to = from + move.offset;
        if (edge && (x + move.dx < 0 || x + move.dx >= size || to < 0 || to >= ground.length)) continue;
        if (field && current + bandM >= loss[to]) continue;
        const drop = field ? moveLoss(move, speed, wind) : move.drop;
        const next = current + drop;
        // Keep the first path when identical tracks in a different order differ only by rounding.
        if (next >= loss[to] - 1e-8 || !(startM - next > ground[to])) continue;
        if (move.a && (!(altitude - drop / 2 > ground[from + move.a]) ||
          !(altitude - drop * move.exit > ground[from + move.b]))) continue;
        loss[to] = next;
        parent[to] = from;
        (bands[Math.floor(next / bandM)] ??= []).push(to);
      }
    }
  }
  return result;
}

/** Launch to pin as [cell, metres AGL] pairs. Only this path crosses the hour worker boundary. */
export function glidePath(reach: ReturnType<typeof solveGlide>, index: number) {
  let n = 0;
  if (reach.arrival[index]! >= 0) for (let i = index; i >= 0; i = reach.parent[i]!) n += 2;
  const path = new Float32Array(n);
  for (let i = index; n; i = reach.parent[i]!) {
    path[--n] = reach.arrival[i]!;
    path[--n] = i;
  }
  return path;
}

/** A diagonal touches both neighbours halfway. A 2:1 step exits the intervening cells at ½ and ¾. */
function glideStep(size: number, dx: number, dy: number) {
  const distance = Math.hypot(dx, dy), offset = dy * size + dx;
  const a = !dx || !dy ? 0 : Math.abs(dy) === 2 ? Math.sign(dy) * size : Math.sign(dx);
  return { distance, offset, a, b: offset - a, exit: distance > 2 ? 0.75 : 0.5 };
}

function moveLoss(move: { east: number; north: number; still: number }, speed: number, wind: { eastMs: number; northMs: number }) {
  const along = wind.eastMs * move.east + wind.northMs * move.north;
  const cross = wind.eastMs * move.north - wind.northMs * move.east;
  const progress = along + Math.sqrt(speed * speed - cross * cross);
  return progress >= 0.1 ? move.still * speed / progress : Infinity;
}

function headings(input: GlideInput, speed: number, sink: number) {
  const { ground, size, stepM } = input;
  const start = ground.length >> 1, z = ground[start]!;
  const stride = Math.max(1, Math.round(departureM / stepM));
  let steepest = 0, allDownhill = true;
  const moves = [];
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      if (dx % 2 === 0 && dy % 2 === 0) continue;
      const { distance, offset, a, b, exit } = glideStep(size, dx, dy);
      // Compare the same terrain in the drag preview and the fine grid, before wind removes headings.
      const span = Math.max(Math.abs(dx), Math.abs(dy));
      const first = ground[start + offset]!;
      const lower = span <= size >> 1 && first < z && (!a || (ground[start + a]! <= z && ground[start + b]! <= z));
      const far = span * stride <= size >> 1 ? ground[start + offset * stride]! : NaN;
      const grade = lower ? (z - (far < first ? far : first)) / (stride * distance * stepM) : 0;
      steepest = Math.max(steepest, grade);
      allDownhill &&= lower;
      const move = { dx, offset, a, b, exit, grade, east: dx / distance, north: -dy / distance, still: distance * stepM * sink / speed, drop: 0 };
      if (!input.field) move.drop = moveLoss(move, speed, input);
      if (Number.isFinite(move.drop)) moves.push(move);
    }
  }
  // Ignore relief below 2 m over 80 m. A summit can descend in every direction.
  const departures = allDownhill || steepest < 2 / departureM ? moves : moves.filter(m => m.grade >= steepest * FACING_SHARE);
  return { moves, departures };
}
