/** Wind as arrows and barbs, in the text colour of the drawing. */
import { clamp, f, KMH, KNOTS } from '../math.ts';
import { circle, path, placed, type Data } from '../svg.ts';

interface Blowing {
  /** m/s */
  readonly speed: number;
  /** Degrees */
  readonly from: number;
}
interface WindLook extends Data {
  /** A light edge, for a mark on a busy background. */
  readonly halo?: boolean;
}
/** Calmer than this has no direction, m/s. */
const CALM = 2 / KMH;

/** An arrow that flies with the wind, longer and thicker the stronger it is. A ring is calm. */
export function arrow(x: number, y: number, wind: Blowing, size = 1, { halo, ...data }: WindLook = {}): string {
  if (wind.speed < CALM) return circle('wind-calm', x, y, 2.4 * size, data);
  const kmh = wind.speed * KMH;
  const long = clamp(10 + kmh * 0.26, 11, 23);
  const [tip, notch, half] = [-long / 2, -long * 0.17, long * 0.3];
  const d = `M0 ${f(-tip)}V${f(tip)}M${f(-half)} ${f(notch)}L0 ${f(tip)} ${f(half)} ${f(notch)}`;
  const force = clamp(kmh / 45);
  const art = (halo ? path('wind-arrow halo', d, { force }) : '') + path('wind-arrow', d, { ...data, force });
  return placed({ x, y, turn: wind.from + 180, scale: size }, art);
}

/**
 * A wind barb with the place at its tip and the shaft towards where the wind comes from. Half a feather is 5 kt, a full one 10, a flag 50.
 * Null is calm.
 */
export function barbPath(
  speed: number,
  size: number,
  isSouth = false
): { readonly line: string; readonly flag: string } | null {
  let left = Math.round((speed * KNOTS) / 5) * 5;
  if (left < 5) return null;
  const out = size * 0.42 * (isSouth ? -1 : 1);
  const gap = size * 0.17;
  let line = `M0 0V${f(-size)}`;
  let flag = '';
  let at = -size;
  for (; left >= 50; left -= 50) {
    flag += `M0 ${f(at)}L${f(out)} ${f(at + gap * 0.4)}L0 ${f(at + gap * 1.5)}Z`;
    at += gap * 1.8;
  }
  /* a lone half feather sits in from the end */
  if (left === 5 && at === -size) at += gap;
  for (; left >= 10; left -= 10) {
    line += `M0 ${f(at)}l${f(out)} ${f(-size * 0.17)}`;
    at += gap;
  }
  if (left >= 5) line += `M0 ${f(at)}l${f(out * 0.52)} ${f(-size * 0.09)}`;
  return { line, flag };
}
interface BarbLook extends WindLook {
  /** Length of the shaft, px. */
  readonly size?: number;
  /** South of the equator the feathers are on the other side. */
  readonly south?: boolean;
}
export function barb(x: number, y: number, wind: Blowing, look: BarbLook = {}): string {
  const { size = 19, south = false, halo, ...data } = look;
  const shape = barbPath(wind.speed, size, south);
  if (!shape) return circle('wind-calm', x, y, size * 0.13, data);
  const d = shape.line + shape.flag;
  const art = (halo ? path('barb halo', d) : '') + path('barb', d, data) + circle('barb-foot', 0, 0, 1.5, data);
  return placed({ x, y, turn: wind.from }, art);
}
/** A wind as the pilot chose to see it. */
export const windMark = (kind: 'barb' | 'arrow', x: number, y: number, wind: Blowing, look: BarbLook = {}): string => {
  if (kind === 'barb') return barb(x, y, wind, look);
  const { size: _, south: __, ...rest } = look;
  return arrow(x, y, wind, 0.92, rest);
};
