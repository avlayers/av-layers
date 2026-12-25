/** What the ground upwind does to the air at a slope. The rules are those of v1 (docs/research/ridge-lift.md). */
import { kmh } from '@av/pilot';
import type { Wind } from '../winds.ts';
import { CELL, pixelMetres, PIXELS, type Slopes } from './slopes.ts';

/** Slower wind has no lee, m/s. */
export const LEE_WIND = kmh(15);
/** Rise or fall of the ground along the wind that makes it a face, m per m. Less is noise. */
export const FACE = 0.18;
/** Least height of a face, m. */
const FACE_M = 25;
/** A continuous descent of this height within this distance has a wake, m. */
const WAKE_DROP_M = 45;
const DESCENT_M = 2000;
/** Greatest length of a wake, m. Its upper limit sinks by 1 m in every 5. */
const WAKE_M = 6000;
const WAKE_FALL = 1 / 5;
/** The ground is read up to this distance upwind, m. */
export const UPWIND_M = DESCENT_M + WAKE_M;

/** `face`: on a continuous rise. `lee`: behind a hill, where the air sinks and is turbulent. */
export type Shelter = 'open' | 'face' | 'lee' | 'unknown';

/** The state at the end of a line of steps with the wind, from the rise of the ground per metre in each step. */
function atEnd(rises: Float64Array, step: number): Shelter {
  const inDescent = Math.floor(DESCENT_M / step);
  const inWake = Math.floor(WAKE_M / step);
  const heights = new Float64Array(rises.length);
  /* wakes by the height of their limit above a line that sinks like them, highest first */
  const wakes: { readonly limit: number; readonly end: number }[] = [];
  let isKnown = true;
  let height = 0;
  let climb = 0;
  let crest = 0;
  let lastFace = -Infinity;
  let isLee = false;
  rises.forEach((given, i) => {
    const isGiven = !Number.isNaN(given);
    const rise = isGiven ? given : 0;
    if (!isGiven) {
      isKnown = false;
      wakes.length = 0;
    }
    heights[i] = height;
    height += rise * step;
    let drop = 0;
    if (rise >= 0) {
      crest = i + 1;
      lastFace = -Infinity;
      climb = rise > 0 ? climb + rise * step : 0;
    } else {
      climb = 0;
      if (rise <= -FACE) lastFace = i;
      if (lastFace > i - inDescent) drop = heights[Math.max(crest, i - inDescent + 1)]! - height;
    }
    if (wakes[0] && wakes[0].end < i) wakes.shift();
    const hasWake = drop >= WAKE_DROP_M;
    const limit = height + i * step * WAKE_FALL + (hasWake ? drop : 0);
    while (wakes.length && wakes.at(-1)!.limit <= limit) wakes.pop();
    if (hasWake) wakes.push({ limit, end: i + inWake });
    isLee = wakes.length > 0 || (rise <= -FACE && drop >= FACE_M);
  });
  if (isLee) return 'lee';
  if (!isKnown) return 'unknown';
  return climb >= FACE_M ? 'face' : 'open';
}

/** Reads the ground from `UPWIND_M` upwind to the place, cell by cell along the wind. */
export function shelterAt(slopes: Slopes, x: number, y: number, [east, north]: Wind): Shelter {
  const speed = Math.hypot(east, north);
  if (speed < LEE_WIND) return 'open';
  const [toEast, toNorth] = [east / speed, north / speed];
  const [column, row] = [Math.floor((x * PIXELS) / CELL), Math.floor((y * PIXELS) / CELL)];
  const isAcross = Math.abs(toEast) >= Math.abs(toNorth);
  /* rows are numbered from north to south */
  const [main, side] = isAcross ? [toEast, -toNorth] : [-toNorth, toEast];
  const [forward, aside] = [main < 0 ? -1 : 1, side < 0 ? -1 : 1];
  const start = (isAcross ? column : row) * forward;
  const ratio = Math.abs(side / main);
  const step = (CELL * pixelMetres(y)) / Math.abs(main);
  const steps = Math.floor(DESCENT_M / step) + Math.floor(WAKE_M / step);
  const rises = Float64Array.from({ length: steps + 1 }, (_, n) => {
    const i = n - steps;
    const along = i * forward;
    const across = (Math.round((start + i) * ratio) - Math.round(start * ratio)) * aside;
    return isAcross
      ? slopes.rise(column + along, row + across, toEast, toNorth)
      : slopes.rise(column + across, row + along, toEast, toNorth);
  });
  return atEnd(rises, step);
}
