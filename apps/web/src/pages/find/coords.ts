/** A position in what somebody typed or pasted: decimals, degrees and minutes, or a link from a map. */
import type { LatLon } from '@av/pilot';

/** A letter for the side of the world stands before or after its number. `O` is the German east. */
const side = (letters: string): string => String.raw`\s*([${letters}])?\s*`;
const DECIMAL = String.raw`(-?\d{1,3}\.\d+)\s*°?`;
const DEGREES = String.raw`(\d{1,3})\s*°\s*(\d{1,2}(?:\.\d+)?)\s*['′’]?\s*(?:(\d{1,2}(?:\.\d+)?)\s*["″”])?`;
const pair = (angle: string): RegExp =>
  new RegExp(`${side('NS')}${angle}${side('NS')}[\\s,;/]+${side('EWO')}${angle}${side('EWO')}`, 'i');
const IN_DECIMALS = pair(DECIMAL);
const IN_DEGREES = pair(DEGREES);

const isBelow = (...letters: readonly (string | undefined)[]): boolean =>
  letters.some(letter => letter !== undefined && /[sw]/i.test(letter));
/** Degrees north or east out of degrees, minutes and seconds; south and west count down. */
function angleOf(isDown: boolean, degrees = '0', minutes = '0', seconds = '0'): number {
  const angle = Number(degrees) + Number(minutes) / 60 + Number(seconds) / 3600;
  return isDown ? -angle : angle;
}
const onEarth = (lat: number, lon: number): LatLon | null =>
  Math.abs(lat) <= 85 && Math.abs(lon) <= 180 ? { lat, lon } : null;

export function placeIn(text: string): LatLon | null {
  const decimals = IN_DECIMALS.exec(text);
  if (decimals) {
    const [, ns, lat, ns2, ew, lon, ew2] = decimals;
    return onEarth(angleOf(isBelow(ns, ns2), lat), angleOf(isBelow(ew, ew2), lon));
  }
  const degrees = IN_DEGREES.exec(text);
  if (!degrees) return null;
  const [, ns, a, b, c, ns2, ew, d, e, g, ew2] = degrees;
  return onEarth(angleOf(isBelow(ns, ns2), a, b, c), angleOf(isBelow(ew, ew2), d, e, g));
}
