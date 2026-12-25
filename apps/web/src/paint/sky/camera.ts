/** Where the days lie on the paper. The camera draws back from one hour that fills the screen, over one day, to the whole week. */
import { mix } from '@av/sky/math';
import { firstOnBar } from '../../core/clockwork.ts';
import { DAYS, FIRST_HOUR, HOURS } from '../../core/time.ts';
import { EDGE, GUTTER } from '../text.ts';

/** Where the camera comes to rest, px: how wide a day is, where the open day begins, and the night between two days. */
interface Stop {
  readonly wide: number;
  readonly start: number;
  readonly night: number;
}
export interface Camera {
  readonly isWeek: boolean;
  /** How far this half of the way is done: from the hour to the day, or from the day to the week, 0 to 1. */
  readonly way: number;
  readonly wide: number;
  readonly night: number;
  /** Day at the left of the week. */
  readonly first: number;
  /** Where an hour of a day is. */
  xOf(day: number): (hour: number) => number;
}
interface Shot {
  /** 0 this hour, 1 the day, 2 the week, and everything between. */
  readonly zoom: number;
  readonly w: number;
  readonly day: number;
  readonly hour: number;
  /** Days the paper is pushed sideways while one slides in. */
  readonly pan: number;
}
const COUNT = HOURS.length;
/** Middle of an hour in hours from the edge of the day. */
const inDay = (hour: number): number => hour - FIRST_HOUR + 0.5;
/** An hour stands here across the picture: beside the launch. */
const HOUR_AT = 0.66;

/** Width of the day while it fills the paper. */
export const dayWidth = (w: number): number => w - GUTTER - EDGE;
export function cameraAt({ zoom, w, day, hour, pan }: Shot): Camera {
  const first = firstOnBar();
  const slot = (w - 8) / DAYS;
  const isWeek = zoom > 1;
  const aDay: Stop = { wide: dayWidth(w), start: GUTTER, night: 26 };
  const [from, to]: readonly [Stop, Stop] = isWeek
    ? [aDay, { wide: slot - 5, start: 4 + (day - first) * slot + 2.5, night: 5 }]
    : [{ wide: COUNT * w, start: w * HOUR_AT - inDay(hour) * w, night: 26 }, aDay];
  /* a camera that draws back evenly halves the width in equal steps */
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
