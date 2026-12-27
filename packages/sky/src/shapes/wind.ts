/** Wind as arrows and barbs, in the text colour of the drawing. */
import { clamp, f, KMH, type Wind } from '../math.ts';
import { isCalm } from '../rules.ts';
import { circle, path, placed, type Data } from '../svg.ts';

interface WindLook extends Data {
  /** A light edge, for a mark on a busy background. */
  readonly halo?: boolean;
}

/** An arrow that flies with the wind, longer and thicker the stronger it is. A ring is calm. */
export function arrow(x: number, y: number, wind: Wind, size = 1, data: Data = {}): string {
  if (isCalm(wind.speed)) return circle('wind-calm', x, y, 2.4 * size, data);
  const kmh = wind.speed * KMH;
  const long = clamp(10 + kmh * 0.26, 11, 23);
  const [tip, notch, half] = [-long / 2, -long * 0.17, long * 0.3];
  const d = `M0 ${f(-tip)}V${f(tip)}M${f(-half)} ${f(notch)}L0 ${f(tip)} ${f(half)} ${f(notch)}`;
  const force = clamp(kmh / 45);
  return placed({ x, y, turn: wind.from + 180, scale: size }, path('wind-arrow', d, { ...data, force }));
}

/** The half feathers of a barb for a speed. `half` is what one of them stands for, m/s. */
export const halfFeathers = (speed: number, half: number): number => Math.round(speed / half);
/** Half feathers in a full one, and in a flag. */
const FULL = 2;
const FLAG = 10;
/** A wind barb with the place at its tip and the shaft towards where the wind comes from. Null is calm. */
export function barbPath(
  halves: number,
  size: number,
  isSouth = false
): { readonly line: string; readonly flag: string } | null {
  let left = halves;
  if (left < 1) return null;
  const out = size * 0.42 * (isSouth ? -1 : 1);
  const gap = size * 0.17;
  let line = `M0 0V${f(-size)}`;
  let flag = '';
  let at = -size;
  for (; left >= FLAG; left -= FLAG) {
    flag += `M0 ${f(at)}L${f(out)} ${f(at + gap * 0.4)}L0 ${f(at + gap * 1.5)}Z`;
    at += gap * 1.8;
  }
  /* a lone half feather sits in from the end */
  if (left === 1 && at === -size) at += gap;
  for (; left >= FULL; left -= FULL) {
    line += `M0 ${f(at)}l${f(out)} ${f(-size * 0.17)}`;
    at += gap;
  }
  if (left) line += `M0 ${f(at)}l${f(out * 0.52)} ${f(-size * 0.09)}`;
  return { line, flag };
}
interface BarbLook extends WindLook {
  /** What half a feather stands for, m/s. */
  readonly half: number;
  /** Length of the shaft, px. */
  readonly size?: number;
  /** South of the equator the feathers are on the other side. */
  readonly south?: boolean;
}
export function barb(x: number, y: number, wind: Wind, look: BarbLook): string {
  const { half, size = 19, south = false, halo, ...data } = look;
  const shape = barbPath(halfFeathers(wind.speed, half), size, south);
  if (!shape) return circle('wind-calm', x, y, size * 0.13, data);
  const d = shape.line + shape.flag;
  const art = (halo ? path('barb halo', d) : '') + path('barb', d, data) + circle('barb-foot', 0, 0, 1.5, data);
  return placed({ x, y, turn: wind.from }, art);
}
