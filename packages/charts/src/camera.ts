/** Positions of the days: one hour across the sheet, which opens into one day or three. */
import { clamp, mix } from '@av/air/math';
import { EDGE, GUTTER } from './sheet.ts';
import { hourAtOffset, offsetOf } from '@av/feed';
import type { View } from './view.ts';

/** The number of days beside each other. */
export type Span = 1 | 2 | 3;

/** The days beside each other: the first one, and their number. The first one has decimals while others come in. */
export interface Shown {
  readonly from: number;
  readonly span: Span;
}
export interface Shot {
  /** 0: the picture of the hour, 1: the days. */
  readonly open: number;
  readonly shown: Shown;
  readonly w: number;
  readonly day: number;
  readonly hour: number;
}
export interface Camera {
  /** Width of a day, and of the gap before it, px. */
  readonly wide: number;
  readonly night: number;
  /** Left edge of a day, px. */
  leftOf(day: number): number;
  /** Position of an hour in its day, px. */
  within(hour: number): number;
  /** Position of an hour of a day, px. */
  xOf(day: number): (hour: number) => number;
  /** The day and the hour at a position. */
  whenAt(x: number): { readonly day: number; readonly hour: number };
}
/** Position of the hour in its picture, as a share of the width: beside the launch. */
const HOUR_AT = 0.66;
/** The gap before a day, for each number of days, px. */
const NIGHTS: Readonly<Record<Span, number>> = { 1: 26, 2: 6, 3: 6 };

export function cameraAt(
  { hours: ofDay, days }: Pick<View, 'hours' | 'days'>,
  { open, shown: { from, span }, w, day, hour }: Shot
): Camera {
  const night = NIGHTS[span];
  const hours = ofDay.length;
  /* one hour is as wide as the sheet */
  const closed = { wide: hours * w, left: w * (HOUR_AT - offsetOf(ofDay, hour)) };
  const opened = (w - GUTTER - EDGE - (span - 1) * night) / span;
  /* an even movement changes the width by equal factors */
  const wide = open === 1 ? opened : closed.wide * (opened / closed.wide) ** open;
  const way = open === 1 ? 1 : (closed.wide - wide) / (closed.wide - opened);
  const left = open === 1 ? 0 : mix(closed.left, GUTTER + (day - from) * (opened + night), way);
  const leftOf = (which: number): number =>
    open === 1 ? GUTTER + (which - from) * (opened + night) : left + (which - day) * (wide + night);
  const within = (at: number): number => (offsetOf(ofDay, at) * wide) / hours;
  return {
    wide,
    night,
    leftOf,
    within,
    xOf: which => at => leftOf(which) + within(at),
    whenAt(x) {
      const first = days[0]!;
      const which = first + clamp(Math.floor((x - leftOf(first) + night / 2) / (wide + night)), 0, days.length - 1);
      return { day: which, hour: hourAtOffset(ofDay, ((x - leftOf(which)) / wide) * hours) };
    }
  };
}

/** Days that move to their places: `share` of the way, 0 to 1. */
export interface Change {
  readonly before: Shown;
  readonly share: number;
}
/** Where the drawing of the days is while they move, px, and its width as a share of its own. */
export interface Strip {
  readonly x: number;
  readonly scale: number;
}
/** The drawing of `after` covers the places of `before` at first. */
export function stripAt(before: Camera, after: Camera, day: number, share: number): Strip {
  const scale = before.wide / after.wide;
  return { x: (before.leftOf(day) - scale * after.leftOf(day)) * (1 - share), scale: mix(scale, 1, share) };
}
