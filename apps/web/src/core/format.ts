/** Numbers as text, in the units of the pilot. */
import { formatter, isTowField, signed, type Format, type Spot } from '@av/pilot';
import { S } from './state.ts';

let current: Format = formatter(S.units);
export function format(): Format {
  if (current.units !== S.units) current = formatter(S.units);
  return current;
}
/** Whether the pictures of a place have heights above it: if the pilot selected that, and always at a tow field. */
export const isAbove = (spot: Spot): boolean => S.above || isTowField(spot);
/** A height above the sea, or above the place like the scale in its pictures. */
export const heightText = (z: number, spot: Spot | null): string =>
  spot && isAbove(spot) ? signed(z - spot.alt, format().height) : format().height(z);
