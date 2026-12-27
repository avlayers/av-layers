/** Numbers as text, in the units of the pilot. */
import { formatter, isTowField, signed, type Format, type Spot } from '@av/pilot';
import { S } from './state.ts';

let current: Format = formatter(S.units);
export function format(): Format {
  if (current.units !== S.units) current = formatter(S.units);
  return current;
}
/** A height above the sea. Above launch if the pilot selected that, and always above a tow field, like the scale in its pictures. */
export const heightText = (z: number, spot: Spot | null): string =>
  spot && (S.above || isTowField(spot)) ? signed(z - spot.alt, format().height) : format().height(z);
