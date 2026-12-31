/** Sizes of the time bar of a wide screen, px. */
import { dayHours, DAYS } from '@av/state';

/** Gap between two days, height of the names, ground line and height of the row, px. */
export const GAP = 20;
export const TOP = 22;
export const FLOOR = TOP + 50;
export const HIGH = FLOOR + 4;

/** Width of a day and of an hour, and the left edge of a day, px. */
export const measuresOf = (w: number) => {
  const day = (w - GAP * (DAYS - 1)) / DAYS;
  return { day, hour: day / dayHours().length, left: (page: number) => page * (day + GAP) };
};
