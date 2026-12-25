/** Example skies as pictures, and the air at a place in one. */
import { strainOver, type Limits } from '@av/pilot';
import { paintDay, paintWind, type Air, type Frame, type Strain } from '@av/sky';
import { clamp, leastBy } from '@av/sky/math';
import { rect } from '@av/sky/svg';
import { format } from '../../core/format.ts';
import { limitsKey, limitsNow } from '../../core/limits.ts';
import { skySheet } from '../../paint/sheet.ts';
import { dayOf, groundOf, placeOf } from './library.ts';

/** The visible part of a day. */
export interface View {
  /** First and last hour, and height, m above the ground. */
  readonly from?: number;
  readonly to?: number;
  readonly up?: number;
  /** Limits to compare the wind with, in place of those of the pilot. Without any the wind is not judged. */
  readonly limits?: Partial<Limits>;
  /** Wind at the landing for each hour, m/s. */
  readonly valley?: readonly number[];
  /** Paler, like days far ahead. */
  readonly pale?: boolean;
  /** Distinguishes two views of one day. */
  readonly key?: string;
}
export interface Paper extends View {
  readonly w: number;
  readonly h: number;
  readonly detail: Frame['detail'];
  /** Hours with wind barbs. */
  readonly barbs?: readonly number[];
}
const NO_STRAIN: Strain = () => 0;
const FOOT = 9;
const HEAD = 6;
/** First and last hour of a whole day, and the usual height, m above the ground. */
export const WHOLE = { from: 5.5, to: 20.5 };
const UP = 3400;
export function frameOf(id: string, paper: Paper): Frame {
  const { w, h, detail, from = WHOLE.from, to = WHOLE.to, up = UP, limits, valley, key = id } = paper;
  const lo = groundOf(id);
  const { launch, landing } = placeOf(id);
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
    strain: limits ? strainOver({ ...limitsNow(), ...limits }, launch, landing) : NO_STRAIN,
    ...(valley ? { valley } : {})
  };
}
/** Heights with wind barbs, as shares of the picture. */
const BARBS_AT = [0.12, 0.37, 0.62, 0.87];
function paint(id: string, paper: Paper): string {
  const { w, h, barbs, pale } = paper;
  const frame = frameOf(id, paper);
  const day = dayOf(id);
  const place = placeOf(id);
  const heights = BARBS_AT.map(share => frame.lo + share * (frame.hi - frame.lo));
  return (
    skySheet(`${frame.id}-sky`, w, h) +
    paintDay(day, place, frame) +
    (barbs ? paintWind(day, place, frame, { hours: barbs, heights, style: 'barb' }) : '') +
    (pale ? rect('far-ahead', { width: w, height: h }, { ahead: 1 }) : '') +
    rect('thumb-ground', { y: frame.floor, width: w, height: h - frame.floor + 1 })
  );
}
const MOST = 160;
const drawn = new Map<string, string>();
/** The content of a drawing, `w` by `h` px. */
export function paintSky(id: string, paper: Paper): string {
  const { w, h, barbs, detail, limits, key = id } = paper;
  const name = [key, w, h, detail, barbs, format().units.wind, limits ? limitsKey() : ''].join('|');
  const cached = drawn.get(name);
  if (cached !== undefined) return cached;
  const art = paint(id, paper);
  if (drawn.size > MOST) drawn.clear();
  drawn.set(name, art);
  return art;
}

/** The air at a position in a picture: `u` across, `v` down, from 0 to 1. */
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
