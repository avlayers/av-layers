/** Positions of the days while the view zooms out: from one hour across the screen to one day, to three days, and to the week. */
import { clamp, mix } from '@av/sky/math';
import { firstBarDay } from '../../core/clockwork.ts';
import { dayHours, DAYS, hourAtOffset, offsetOf } from '../../core/time.ts';
import { EDGE, GUTTER } from '../sheet.ts';

/** A zoom level, px: width of a day, left edge of the first day of the bar, and the gap between two days. */
interface Stop {
  readonly wide: number;
  readonly start: number;
  readonly night: number;
}
/** The zoom levels by their number. */
export const ZOOM = { hour: 0, day: 1, days: 2, week: 3 } as const;
export interface Camera {
  /** Between the hour and the day it is below 1, and between two other levels it has decimals too. */
  readonly zoom: number;
  readonly wide: number;
  readonly night: number;
  /** First day of the time bar. */
  readonly first: number;
  /** Position of an hour of a day, px. */
  xOf(day: number): (hour: number) => number;
  /** The day and the hour at a position. */
  whenAt(x: number): { readonly day: number; readonly hour: number };
}
export interface Shot {
  readonly zoom: number;
  readonly w: number;
  readonly day: number;
  readonly hour: number;
  /** The first of three days. */
  readonly from: number;
  /** Offset in days while another day slides in. */
  readonly pan: number;
}
/** Position of the hour in its picture, as a share of the width: beside the launch. */
const HOUR_AT = 0.66;
/** The gaps between days, and the free space beside the week, which is above the days of the time bar, px. */
const NIGHTS = { day: 26, days: 10, week: 5 } as const;
const BESIDE = 6.5;

/** Zoom levels, with the days counted from the first one of the bar. */
function stopsOf({ w, day, hour, from }: Shot, first: number): readonly Stop[] {
  /** Some days, of which `shown` is the first, between two margins. */
  const level = (count: number, shown: number, night: number, left: number = GUTTER, right: number = EDGE): Stop => {
    const wide = (w - left - right - (count - 1) * night) / count;
    return { wide, night, start: left - (shown - first) * (wide + night) };
  };
  /* one hour is as wide as the sheet */
  const wide = dayHours().length * w;
  const start = w * (HOUR_AT - offsetOf(hour)) - (day - first) * (wide + NIGHTS.day);
  return [
    { wide, night: NIGHTS.day, start },
    level(1, day, NIGHTS.day),
    level(3, from, NIGHTS.days),
    level(DAYS, first, NIGHTS.week, BESIDE, BESIDE)
  ];
}
export function cameraAt(shot: Shot): Camera {
  const { zoom, pan } = shot;
  const first = firstBarDay();
  const stops = stopsOf(shot, first);
  const level = Math.min(stops.length - 2, Math.floor(zoom));
  const [a, b] = [stops[level]!, stops[level + 1]!];
  /* an even zoom changes the width by equal factors */
  const wide = a.wide * (b.wide / a.wide) ** (zoom - level);
  const way = (a.wide - wide) / (a.wide - b.wide);
  const night = mix(a.night, b.night, way);
  const start = mix(a.start, b.start, way) - pan * (wide + night);
  const hourWide = wide / dayHours().length;
  const leftOf = (which: number): number => start + (which - first) * (wide + night);
  return {
    zoom,
    wide,
    night,
    first,
    xOf(day) {
      const left = leftOf(day);
      return hour => left + offsetOf(hour) * hourWide;
    },
    whenAt(x) {
      const day = first + clamp(Math.floor((x - start + night / 2) / (wide + night)), 0, DAYS - 1);
      return { day, hour: hourAtOffset((x - leftOf(day)) / hourWide) };
    }
  };
}
