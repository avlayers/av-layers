/** Numbers as text, in the units of the pilot. */
import { formatter, signed, type Format, type Spot } from '@av/pilot';
import { S } from './state.ts';

let current: Format = formatter(S.units);
export function format(): Format {
  if (current.units !== S.units) current = formatter(S.units);
  return current;
}
/** A height above the sea, or above launch if the pilot selected that. */
export function heightText(z: number, spot: Spot | null): string {
  if (!S.above || !spot) return format().height(z);
  /* rounding errors must not put the launch below itself */
  const up = z - spot.alt;
  return signed(up >= -4 ? Math.abs(up) : up, format().height);
}
