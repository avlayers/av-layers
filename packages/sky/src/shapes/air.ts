/** Moving air without a cloud, inversions and airspace. */
import { liftArrows, liftStep } from '@av/tokens';
import type { Zone } from '../hour.ts';
import { f } from '../math.ts';
import { gradient, path, rect } from '../svg.ts';
import { strip, through, type Pt } from './line.ts';

/** Spacing of the arrows of a climb, px. */
const RUNG = { half: 7, rise: 6, step: 11 };
/** A climb as arrows below `top`, as many as fit above `foot`. Torn thermals are dashed and out of line. */
export function climbArrows(x: number, top: number, foot: number, climb: number, torn = false): string {
  const { half, rise, step } = RUNG;
  const count = liftArrows(climb, Math.floor((foot - top) / step) + 1);
  let d = '';
  for (let i = 0; i < count; i++) {
    const aside = i % 2 ? 3 : -3;
    d += `M${f(x - half + (torn ? aside : 0))} ${f(top + i * step)}l${half} ${-rise} ${half} ${rise}`;
  }
  return d && path('climb', d, { lift: liftStep(climb), torn });
}
/** Two arrows into the base of a cloud that pulls. */
export const updraft = (x: number, base: number, climb: number): string =>
  path(
    'updraft',
    `M${f(x - 10)} ${f(base + 17)}q7.5 -3.5 8.5 -13M${f(x + 10)} ${f(base + 17)}q-7.5 -3.5 -8.5 -13M${f(x - 6)} ${f(base + 9)}l4.7 -5 1.8 6.5M${f(x + 6)} ${f(base + 9)}l-4.7 -5 -1.8 6.5`,
    { lift: liftStep(climb) }
  );

/** Arrows down, for air that sinks over a wide area. */
export function sinking(x0: number, x1: number, y0: number, y1: number, strength: number): string {
  const height = Math.min(26, (y1 - y0) * 0.6);
  if (height < 10) return '';
  const count = Math.max(1, Math.min(4, Math.round((x1 - x0) / 80)));
  const y = (y0 + y1) / 2 - height / 2;
  let d = '';
  for (let i = 0; i < count; i++)
    d += `M${f(x0 + ((i + 0.5) * (x1 - x0)) / count)} ${f(y)}v${f(height)}m-5 -5.5l5 5.5 5 -5.5`;
  return path('sinking-air', d, { strength });
}
/** Lines of lee waves. */
export function waves(x0: number, x1: number, y0: number, y1: number, strength: number): string {
  let d = '';
  const count = Math.max(2, Math.min(4, Math.round((y1 - y0) / 26)));
  for (let i = 0; i < count; i++) {
    d += `M${f(x0 + 3)} ${f(y0 + ((i + 0.5) * (y1 - y0)) / count)}`;
    for (let x = x0 + 3, bow = 0; x + 23 < x1; x += 23, bow++) d += `q11.5 ${bow % 2 ? 8 : -8} 23 0`;
  }
  return path('wave-lines', d, { strength });
}

interface Inversion {
  /** The height of the inversion. */
  readonly edge: readonly Pt[];
  /** Upper edge of the tint above it, and lower edge of the haze below it. */
  readonly above: readonly Pt[];
  readonly below?: readonly Pt[];
  /** 0 to 1. */
  readonly strength: number;
  /** Cold air on the floor of a valley. */
  readonly onGround: boolean;
}
export function inversion(id: string, { edge, above, below, strength, onGround }: Inversion): string {
  const held =
    below &&
    gradient(`${id}h`, [
      ['held-air', 0, { strength, ground: onGround }],
      ['held-air', 1, { ground: onGround, end: true }]
    ]) + path('', strip(edge, below), { fill: `${id}h` });
  const glow = gradient(`${id}g`, [
    ['inversion-glow clear', 0],
    ['inversion-glow', 1, { strength }]
  ]);
  return `${held ?? ''}${glow}${path('', strip(above, edge), { fill: `${id}g` })}${path('inversion', through(edge), { strength })}`;
}

interface ZoneBox {
  readonly x: number;
  readonly width: number;
  readonly top: number;
  readonly foot: number;
  /** The limit that one would reach: from below the floor, from above the ceiling. None if it is outside of the picture. */
  readonly edge: 'top' | 'foot' | null;
}
/** Distance of the band inside of a limit, px. */
const INSIDE = 4;
/** The tint of an airspace, and one of its limits. */
export function zoneArt(kind: string, { x, width, top, foot, edge }: ZoneBox): string {
  const is = { zone: kind };
  const area = rect('airspace-area', { x, y: top, width, height: foot - top }, is);
  if (!edge) return area;
  const [at, inside] = edge === 'top' ? [top, INSIDE] : [foot, -INSIDE];
  const line = (name: string, y: number): string => path(name, `M${f(x)} ${f(y)}h${f(width)}`, is);
  return area + line('airspace-band', at + inside) + line('airspace-edge', at);
}
/** Airspace over a place. */
export function airspace(
  zones: readonly Zone[] = [],
  y: (z: number) => number,
  width: number,
  lo: number,
  hi: number
): string {
  const zone = ({ from, to, kind }: Zone): string => {
    if (from >= hi || to <= lo) return '';
    const isGrounded = from <= lo;
    const top = Math.max(-2, y(Math.min(to, hi + 200)));
    const foot = y(Math.max(from, lo - 400));
    const edge = isGrounded ? 'top' : 'foot';
    return zoneArt(kind, { x: 0, width, top, foot, edge: isGrounded && to >= hi ? null : edge });
  };
  return zones.map(zone).join('');
}
