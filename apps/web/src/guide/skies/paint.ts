/** Example skies as pictures, and what is under a finger on one. */
import { paintDay, paintWind, type Air, type Frame, type Limits } from '@av/sky';
import { clamp, f, leastBy } from '@av/sky/math';
import { limitsKey, U } from '../../core/world.ts';
import { skyGradient } from '../../paint/text.ts';
import { dayOf, groundOf, placeOf } from './library.ts';

/** What of a day is shown, and how. */
export interface View {
  /** Edges of the day, h, and how high the paper reaches over the ground, m. */
  readonly from?: number;
  readonly to?: number;
  readonly up?: number;
  readonly limits?: Limits;
  /** Wind on the landing for each hour, m/s. */
  readonly valley?: readonly number[];
  /** Paler, as days far ahead are. */
  readonly pale?: boolean;
  /** Tells two views of one day apart. */
  readonly key?: string;
}
export interface Paper extends View {
  readonly w: number;
  readonly h: number;
  readonly detail: Frame['detail'];
  /** Hours with wind barbs. */
  readonly barbs?: readonly number[];
}
/** No wind of an example is too much for it, m/s. */
const NO_LIMITS: Limits = { wind: 60, gust: 70, land: 60 };
const FOOT = 9;
const HEAD = 6;
/** The edges of a whole day, h, and how high the paper reaches, m. */
export const WHOLE = { from: 5.5, to: 20.5 };
const UP = 3400;
export function frameOf(id: string, paper: Paper): Frame {
  const { w, h, detail, from = WHOLE.from, to = WHOLE.to, up = UP, limits = NO_LIMITS, valley, key = id } = paper;
  const lo = groundOf(id);
  const floor = h - FOOT;
  return {
    id: `g${key.replace(/\W/g, '')}`,
    x: hour => ((hour - from) / (to - from)) * w,
    y: z => floor - ((z - lo) / up) * (floor - HEAD),
    from,
    to,
    lo,
    hi: lo + up,
    floor,
    detail,
    limits,
    ...(valley ? { valley } : {})
  };
}
/** Heights with wind barbs, as shares of the paper. */
const BARBS_AT = [0.12, 0.37, 0.62, 0.87];
function paint(id: string, paper: Paper): string {
  const { w, h, barbs, pale } = paper;
  const frame = frameOf(id, paper);
  const day = dayOf(id);
  const place = placeOf(id);
  const heights = BARBS_AT.map(share => frame.lo + share * (frame.hi - frame.lo));
  const wind = barbs ? paintWind(day, place, frame, { hours: barbs, heights, style: 'barb', unit: U().barb }) : '';
  const haze = `<rect width="${w}" height="${h}" fill="var(--wm-sky-low)" fill-opacity=".3"/>`;
  return (
    `<defs>${skyGradient(`${frame.id}-sky`)}</defs><rect width="${w}" height="${h}" fill="url(#${frame.id}-sky)"/>` +
    paintDay(day, place, frame) +
    wind +
    (pale ? haze : '') +
    `<rect y="${f(frame.floor)}" width="${w}" height="${f(h - frame.floor + 1)}" fill="var(--wm-ground)"/>`
  );
}
const MOST = 160;
const drawn = new Map<string, string>();
/** One example as the inside of an SVG, `w` by `h`. */
export function paintSky(id: string, paper: Paper): string {
  const { w, h, barbs, detail, limits, key = id } = paper;
  const name = [key, w, h, detail, barbs, U().units.wind, limits ? limitsKey() : ''].join('|');
  const held = drawn.get(name);
  if (held !== undefined) return held;
  const art = paint(id, paper);
  if (drawn.size > MOST) drawn.clear();
  drawn.set(name, art);
  return art;
}

/** The air under a finger on a picture: `u` across, `v` down, both 0 to 1. */
export function airAt(
  id: string,
  paper: Paper,
  { u, v }: { readonly u: number; readonly v: number }
): { readonly hour: number; readonly air: Air; readonly z: number } {
  const { from, to, lo, hi, floor } = frameOf(id, paper);
  const hour = clamp(from + u * (to - from), from, to);
  const air = leastBy(dayOf(id).airs, one => Math.abs(one.hour.hour - hour))!;
  return { hour, air, z: Math.max(lo, lo + ((floor - v * paper.h) / (floor - HEAD)) * (hi - lo)) };
}
