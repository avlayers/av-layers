/** Air that moves without a cloud, air nobody forecasts, and air with an owner. */
import type { Zone } from '../hour.ts';
import { INK } from '../ink.ts';
import { f } from '../math.ts';
import { LINE } from './line.ts';

/** Air that sinks over a wide area: a few calm arrows down, never a pattern. */
export function sinking(x0: number, x1: number, y0: number, y1: number, strength: number): string {
  const height = Math.min(26, (y1 - y0) * 0.6);
  if (height < 10) return '';
  const count = Math.max(1, Math.min(4, Math.round((x1 - x0) / 80)));
  const y = (y0 + y1) / 2 - height / 2;
  let d = '';
  for (let i = 0; i < count; i++)
    d += `M${f(x0 + ((i + 0.5) * (x1 - x0)) / count)} ${f(y)}v${f(height)}m-5 -5.5l5 5.5 5 -5.5`;
  return `<path d="${d}" ${LINE} stroke="${INK.sink}" stroke-width="${f(1.8 + strength)}" stroke-opacity=".6"/>`;
}

/** Smooth wave lines. */
export function waves(x0: number, x1: number, y0: number, y1: number, strength: number): string {
  let d = '';
  const count = Math.max(2, Math.min(4, Math.round((y1 - y0) / 26)));
  for (let i = 0; i < count; i++) {
    d += `M${f(x0 + 3)} ${f(y0 + ((i + 0.5) * (y1 - y0)) / count)}`;
    for (let x = x0 + 3, bow = 0; x + 23 < x1; x += 23, bow++) d += `q11.5 ${bow % 2 ? 8 : -8} 23 0`;
  }
  return `<path d="${d}" ${LINE} stroke="${INK.wave}" stroke-width="${f(1.6 + 1.2 * strength)}" stroke-opacity="${f(0.5 + 0.35 * strength)}"/>`;
}

/** Pattern for "no data here": never blank, never a made-up sky. */
export const hatch = (id: string, gap: number): string =>
  `<pattern id="${id}" width="${gap}" height="${gap}" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0V${gap}" stroke="${INK.gap}" stroke-width="1.6" stroke-opacity=".55"/></pattern>`;

/** Line, dash and tint of each kind of airspace. A full line needs permission, a broken one a radio or a look at the notices. */
export const ZONES: Readonly<
  Record<Zone['kind'], { readonly ink: string; readonly dash: string; readonly tint: number }>
> = {
  ctl: { ink: INK.air, dash: '', tint: 0.08 },
  radio: { ink: INK.air, dash: '8 6', tint: 0.04 },
  nogo: { ink: INK.no, dash: '', tint: 0.12 },
  danger: { ink: INK.no, dash: '8 6', tint: 0.05 },
  notice: { ink: INK.quiet, dash: '3 6', tint: 0.03 }
};
/** Airspace over a place: rooms with their floor, or with their ceiling when they start at the ground. */
export function rooms(
  zones: readonly Zone[] = [],
  y: (z: number) => number,
  width: number,
  lo: number,
  hi: number
): string {
  const room = ({ from, to, kind }: Zone): string => {
    if (from >= hi || to <= lo) return '';
    const { ink, dash, tint } = ZONES[kind];
    const top = Math.max(-2, y(Math.min(to, hi + 200)));
    const foot = y(Math.max(from, lo - 400));
    const grounded = from <= lo;
    const edge = grounded ? top : foot;
    const fill = `<rect y="${f(top)}" width="${width}" height="${f(Math.max(0, foot - top))}" fill="${ink}" fill-opacity="${tint}"/>`;
    if (grounded && to >= hi) return fill;
    return `${fill}<path d="M0 ${f(edge + (grounded ? 4 : -4))}H${width}" stroke="${ink}" stroke-width="5" stroke-opacity="${tint * 3}"/><path d="M0 ${f(edge)}H${width}" stroke="${ink}" stroke-width="2"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
  };
  return zones.map(room).join('');
}
