/** Example skies as pictures, and the hour and height at a place in one. */
import { strainOver, type Limits } from '@av/pilot';
import { paintDay, paintWind, type Frame, type Strain } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { clamp } from '@av/sky/math';
import { rect } from '@av/sky/svg';
import { format } from '../../core/format.ts';
import { limitsKey, limitsNow } from '../../core/limits.ts';
import { skySheet } from '../../paint/sheet.ts';
import { climbRow, coverRow, peakOf, warmthRow } from '../../paint/sky/index.ts';
import { dayOf, groundOf, placeOf } from './library.ts';

/** The visible part of a day. */
export interface View {
  /** First and last hour, and height, m above the ground. */
  readonly from?: number;
  readonly to?: number;
  readonly up?: number | undefined;
  /** Limits to compare the wind with, in place of those of the pilot. Without any the wind is not judged. */
  readonly limits?: Partial<Limits>;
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
/** Free space above and below the weather, px. The open picture has the rows of the windgram there. */
const SPACE = {
  full: { head: 28, foot: 16 },
  card: { head: 6, foot: 9 },
  days: { head: 6, foot: 9 }
} as const;
/** First and last hour of a whole day. */
export const WHOLE = { from: 5.5, to: 20.5 };
/** Least height of a picture, and how much of its height the lift and the cumulus fill, m above the ground and as a share. */
const LEAST = 1800;
const FILLED = 0.84;
const usualHeight = (id: string): number =>
  Math.max(LEAST, ...dayOf(id).airs.map(({ hour }) => (peakOf(hour) - hour.ground) / FILLED));
export function frameOf(id: string, paper: Paper): Frame {
  const { w, h, detail, from = WHOLE.from, to = WHOLE.to, up = usualHeight(id), limits, key = id } = paper;
  const lo = groundOf(id);
  const { launch } = placeOf(id);
  const { head, foot } = SPACE[detail];
  const floor = h - foot;
  return {
    id: `g${key.replace(/\W/g, '')}`,
    x: hour => ((hour - from) / (to - from)) * w,
    y: z => floor - ((z - lo) / up) * (floor - head),
    from,
    to,
    lo,
    hi: lo + up,
    floor,
    detail,
    isotherms: format().isotherms,
    strain: limits ? strainOver({ ...limitsNow(), ...limits }, launch) : NO_STRAIN
  };
}
/** Heights with wind barbs, as shares of the picture. A card has room for half of them. */
const BARBS_AT = { full: [0.08, 0.24, 0.4, 0.56, 0.72, 0.88], card: [0.2, 0.5, 0.8], days: [] } as const;
function paint(id: string, paper: Paper): string {
  const { w, h, barbs, pale } = paper;
  const frame = frameOf(id, paper);
  const day = dayOf(id);
  const place = placeOf(id);
  const heights = BARBS_AT[paper.detail].map(share => frame.lo + share * (frame.hi - frame.lo));
  const about = { airs: day.airs, x: frame.x };
  return (
    skySheet(`${frame.id}-sky`, w, h) +
    paintDay(day, place, frame) +
    (barbs ? paintWind(day, place, frame, { hours: barbs, heights }) : '') +
    (pale ? rect('far-ahead', { width: w, height: h }, { ahead: 1 }) : '') +
    rect('thumb-ground', { y: frame.floor, width: w, height: h - frame.floor + 1 }) +
    (frame.detail === 'full' ? coverRow(about) + climbRow(about) + warmthRow(h, about) : '')
  );
}
const drawn = new Cache<string, string>(160);
/** The content of a drawing, `w` by `h` px. */
export function paintSky(id: string, paper: Paper): string {
  const name = [id, JSON.stringify(paper), JSON.stringify(format().units), paper.limits ? limitsKey() : ''].join('|');
  return drawn.of(name, () => paint(id, paper));
}

/** The hour and the height, m above the sea, at a position in a picture: `u` across, `v` down, from 0 to 1. */
export function placeIn(
  id: string,
  paper: Paper,
  { u, v }: { readonly u: number; readonly v: number }
): { readonly hour: number; readonly z: number } {
  const { from, to, lo, hi, floor } = frameOf(id, paper);
  const hour = clamp(from + u * (to - from), from, to);
  return { hour, z: Math.max(lo, lo + ((floor - v * paper.h) / (floor - SPACE[paper.detail].head)) * (hi - lo)) };
}
