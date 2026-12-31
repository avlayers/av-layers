import { KPH_PER_MPS } from '@av/contracts/units';
import { GLIDE_CLEARANCE_M, GLIDE_CLEARANCE_RAMP } from '@av/soaring/glide';
import { sampleWind, type WindField } from './glide-wind';

/** Initial headings follow the steepest descent unless relief falls below the terrain noise floor. */
export const DEPARTURE = { distanceM: 80, minReliefM: 2, minGradeShare: 0.8 } as const;
const MIN_PROGRESS_MPS = 0.1;
const LOSS_TIE_M = 1e-8;
const BAND_SHARE = 0.99;

export interface Settings {
  /** Height above the centre cell. */
  extraM: number;
  ratio: number;
  speedKmh: number;
  extraSinkMs?: number;
  /** Least arrival in m AGL. Also sets the clearance over the terrain flown over. */
  minArrival?: number;
}

/** Least height above the terrain flown over, in m, after losing `lossM` since launch. */
export function clearanceM(minArrival: number, lossM: number) {
  return Math.min(Math.max(GLIDE_CLEARANCE_M, minArrival), GLIDE_CLEARANCE_RAMP * lossM);
}

export function sinkMs(settings: Settings) {
  return settings.speedKmh / KPH_PER_MPS / settings.ratio + (settings.extraSinkMs ?? 0);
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
  const start = ground.length >> 1, startM = ground[start] + extraM, min = input.minArrival ?? 0;
  if (!Number.isFinite(startM)) return result;

  const speed = input.speedKmh / KPH_PER_MPS, wind = { eastMs: 0, northMs: 0 };
  const crossesGap = gapCheck(field, stepM);
  const sink = sinkMs(input);
  const { moves, departures } = headings(input, speed, sink);
  if (!departures.length) {
    arrival[start] = extraM;
    return result;
  }
  // Even the strongest tailwind must cost more than one band, so no move stays in the current band.
  const bandM = BAND_SHARE * (field ? stepM * sink / (speed + field.maxWindMs) : Math.min(...moves.map(move => move.drop)));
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
      const east = windX + (x - (size >> 1)) * stepM;
      const south = windY + (Math.floor(from / size) - (size >> 1)) * stepM;
      if (field && !sampleWind(field, east, south, agl, wind)) {
        result.missingWind = true;
        parent[from] = -1;
        if (from === start) arrival[start] = extraM;
        if (from === stopAt) return result;
        continue;
      }
      arrival[from] = agl;
      if (from === stopAt) return result;
      // Only a cell with the clearance is flown over. The need grows with loss, so the least-loss label decides exactly.
      if (!(agl >= clearanceM(min, current))) continue;
      const leaving = from === start || (stepM < DEPARTURE.distanceM && parent[from] === start &&
        Math.hypot(x - (size >> 1), Math.floor(from / size) - (size >> 1)) * stepM < DEPARTURE.distanceM);
      for (const move of leaving ? departures : moves) {
        const to = from + move.offset;
        if (edge && (x + move.dx < 0 || x + move.dx >= size || to < 0 || to >= ground.length)) continue;
        if (field && current + bandM >= loss[to]) continue;
        const drop = field ? moveLoss(move, speed, sink, wind) : move.drop;
        const next = current + drop;
        // Keep the first path when identical tracks in a different order differ only by rounding.
        if (next >= loss[to] - LOSS_TIE_M || !(startM - next > ground[to])) continue;
        if (move.a && (!(altitude - drop / 2 - ground[from + move.a] >= clearanceM(min, current + drop / 2)) ||
          !(altitude - drop * move.exit - ground[from + move.b] >= clearanceM(min, current + drop * move.exit)))) continue;
        if (crossesGap && crossesGap(east, south, agl, startM - next - ground[to], move)) {
          result.missingWind = true;
          continue;
        }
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
  const out: number[] = [];
  if (reach.arrival[index]! >= 0) for (let i = index; i >= 0; i = reach.parent[i]!) out.push(reach.arrival[i]!, i);
  return new Float32Array(out.reverse());
}

/** A diagonal touches both neighbours halfway. A 2:1 step exits the intervening cells at ½ and ¾. */
function glideStep(size: number, dx: number, dy: number) {
  const distance = Math.hypot(dx, dy), offset = dy * size + dx;
  const a = !dx || !dy ? 0 : Math.abs(dy) === 2 ? Math.sign(dy) * size : Math.sign(dx);
  return { distance, offset, a, b: offset - a, exit: distance > 2 ? 0.75 : 0.5 };
}

export function moveLoss(move: { east: number; north: number; distanceM: number }, speed: number, sink: number, wind: { eastMs: number; northMs: number }) {
  const along = wind.eastMs * move.east + wind.northMs * move.north;
  const cross = wind.eastMs * move.north - wind.northMs * move.east;
  const progress = along + Math.sqrt(speed * speed - cross * cross);
  return progress >= MIN_PROGRESS_MPS ? move.distanceM * sink / progress : Infinity;
}

function headings(input: GlideInput, speed: number, sink: number) {
  const { ground, size, stepM } = input;
  const start = ground.length >> 1, z = ground[start]!;
  const stride = Math.max(1, Math.round(DEPARTURE.distanceM / stepM));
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
      const move = { dx, dy, offset, a, b, exit, grade, east: dx / distance, north: -dy / distance, distanceM: distance * stepM, drop: 0 };
      if (!input.field) move.drop = moveLoss(move, speed, sink, input);
      if (Number.isFinite(move.drop)) moves.push(move);
    }
  }
  // A summit can descend in every direction.
  const departures = allDownhill || steepest < DEPARTURE.minReliefM / DEPARTURE.distanceM ? moves : moves.filter(m => m.grade >= steepest * DEPARTURE.minGradeShare);
  return { moves, departures };
}

/** On a cliff two valid endpoints can straddle an entire absent wind layer. */
function gapCheck(field: WindField | undefined, stepM: number) {
  if (!field) return;
  const n = field.size ** 2;
  const levels = field.levels.filter((_, i) => [field.east, field.north].some(a => a.subarray(i * n, (i + 1) * n).includes(NaN)));
  if (!levels.length) return;
  const out = { eastMs: 0, northMs: 0 };
  return (east: number, south: number, a: number, b: number, move: { dx: number; dy: number }) => {
    for (const level of levels) {
      if (!((level - a) * (level - b) < 0)) continue;
      const travel = stepM * (level - a) / (b - a);
      if (!sampleWind(field, east + move.dx * travel, south + move.dy * travel, level, out)) return true;
    }
    return false;
  };
}
