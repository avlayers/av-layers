/** Round heights across a picture, so far apart that their numbers have room. */
import type { Format } from '@av/pilot';

/** Least distance between two numbers, px. */
const APART = 26;
/** `lo` is the lowest height of the picture, and `y` its scale, from metres to px. */
export function ticksOn(
  format: Format,
  lo: number,
  y: (z: number) => number,
  from: number,
  to: number,
  apart = APART
): readonly number[] {
  const perMetre = (y(lo) - y(lo + 100)) / 100;
  return format.ticks(from, to, apart / perMetre);
}
