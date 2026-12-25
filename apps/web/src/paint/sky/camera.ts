/** Positions of the days while the view zooms out from one hour across the screen to one day and to the week. */
import { mix } from '@av/sky/math';
import { firstBarDay } from '../../core/clockwork.ts';
import { DAYS, FIRST_HOUR, HOURS } from '../../core/time.ts';
import { EDGE, GUTTER } from '../sheet.ts';

/** A zoom level, px: width of a day, left edge of the open day, and the gap between two days. */
interface Stop {
  readonly wide: number;
  readonly start: number;
  readonly night: number;
}
export interface Camera {
  readonly isWeek: boolean;
  /** Progress from the hour to the day, or from the day to the week, 0 to 1. */
  readonly way: number;
  readonly wide: number;
  readonly night: number;
  /** First day of the week. */
  readonly first: number;
  /** Position of an hour of a day, px. */
  xOf(day: number): (hour: number) => number;
}
interface Shot {
  /** 0 one hour, 1 the day, 2 the week. */
  readonly zoom: number;
  readonly w: number;
  readonly day: number;
  readonly hour: number;
  /** Offset in days while another day slides in. */
  readonly pan: number;
}
const COUNT = HOURS.length;
/** Middle of an hour, in hours from the left edge of the day. */
const inDay = (hour: number): number => hour - FIRST_HOUR + 0.5;
/** Position of the hour in its picture, as a share of the width: beside the launch. */
const HOUR_AT = 0.66;

/** Width of a day that fills the screen. */
export const dayWidth = (w: number): number => w - GUTTER - EDGE;
export function cameraAt({ zoom, w, day, hour, pan }: Shot): Camera {
  const first = firstBarDay();
  const slot = (w - 8) / DAYS;
  const isWeek = zoom > 1;
  const aDay: Stop = { wide: dayWidth(w), start: GUTTER, night: 26 };
  const [from, to]: readonly [Stop, Stop] = isWeek
    ? [aDay, { wide: slot - 5, start: 4 + (day - first) * slot + 2.5, night: 5 }]
    : [{ wide: COUNT * w, start: w * HOUR_AT - inDay(hour) * w, night: 26 }, aDay];
  /* an even zoom changes the width by equal factors */
  const wide = from.wide * (to.wide / from.wide) ** (isWeek ? zoom - 1 : zoom);
  const way = (from.wide - wide) / (from.wide - to.wide);
  const start = mix(from.start, to.start, way);
  const night = mix(from.night, to.night, way);
  return {
    isWeek,
    way,
    wide,
    night,
    first,
    xOf(which) {
      const left = start + (which - day - pan) * (wide + night);
      return at => left + inDay(at) * (wide / COUNT);
    }
  };
}
