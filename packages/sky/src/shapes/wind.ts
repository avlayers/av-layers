/** Wind as arrows and barbs. */
import { clamp, f, KMH, KNOTS } from '../math.ts';
import { LINE } from './line.ts';

/** Wind arrow, flying with the wind. Length and weight grow with speed; a ring is calm. */
export function arrow(
  x: number,
  y: number,
  wind: { readonly speed: number; readonly from: number },
  color: string,
  size = 1,
  halo?: string
): string {
  const kmh = wind.speed * KMH;
  if (kmh < 2)
    return `<circle cx="${f(x)}" cy="${f(y)}" r="${f(2.4 * size)}" fill="none" stroke="${color}" stroke-width="1.7"/>`;
  const long = clamp(10 + kmh * 0.26, 11, 23) * size;
  const width = (1.6 + clamp(kmh / 45) * 1.6) * size;
  const notch = -long / 2 + long * 0.33;
  const d = `M0 ${f(long / 2)}V${f(-long / 2)}M${f(-long * 0.3)} ${f(notch)}L0 ${f(-long / 2)} ${f(long * 0.3)} ${f(notch)}`;
  const back = halo
    ? `<path d="${d}" stroke="${halo}" stroke-width="${f(width + 2.4)}" ${LINE} stroke-opacity=".8"/>`
    : '';
  return `<g transform="translate(${f(x)} ${f(y)}) rotate(${Math.round(wind.from + 180)})">${back}<path d="${d}" stroke="${color}" stroke-width="${f(width)}" ${LINE}/></g>`;
}

/**
 * Wind barb as pilots know it: the tip is the place, the shaft comes from where the wind comes from.
 * Half a feather is 5 knots, a full one 10, a flag 50, whatever unit the numbers have: that is what a barb means everywhere. Null is calm.
 */
export function barbPath(
  /** m/s */
  speed: number,
  size: number,
  south = false
): { readonly line: string; readonly flag: string } | null {
  let left = Math.round((speed * KNOTS) / 5) * 5;
  if (left < 5) return null;
  const out = size * 0.42 * (south ? -1 : 1);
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
const HALO = 3.8;
export function barb(
  x: number,
  y: number,
  from: number,
  speed: number,
  color: string,
  { size = 19, halo, south = false }: { readonly size?: number; readonly halo?: string; readonly south?: boolean } = {}
): string {
  const path = barbPath(speed, size, south);
  if (!path) {
    const calm = (ink: string, width: number) =>
      `<circle cx="${f(x)}" cy="${f(y)}" r="${f(size * 0.13)}" fill="none" stroke="${ink}" stroke-width="${width}"/>`;
    return (halo ? calm(halo, 3.6) : '') + calm(color, 1.5);
  }
  const draw = (ink: string, width: number) =>
    `<path d="${path.line}${path.flag}" fill="${path.flag ? ink : 'none'}" stroke="${ink}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
  return `<g transform="translate(${f(x)} ${f(y)}) rotate(${Math.round(from)})">${halo ? draw(halo, HALO) : ''}${draw(color, 1.5)}<circle r="1.5" fill="${color}"/></g>`;
}
