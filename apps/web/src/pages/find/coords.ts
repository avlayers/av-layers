/** Reads a position from text: decimal degrees, degrees and minutes, or the link of another map. */
import type { LatLon } from '@av/pilot';

/** The letter of the hemisphere, before or after its number. `O` is east in German. */
const hemisphere = (letters: string): string => String.raw`\s*([${letters}])?\s*`;
const DECIMAL = String.raw`(-?\d{1,3}\.\d+)\s*°?`;
const DEGREES = String.raw`(\d{1,3})\s*°\s*(\d{1,2}(?:\.\d+)?)\s*['′’]?\s*(?:(\d{1,2}(?:\.\d+)?)\s*["″”])?`;
const pair = (angle: string): RegExp =>
  new RegExp(
    `${hemisphere('NS')}${angle}${hemisphere('NS')}[\\s,;/]+${hemisphere('EWO')}${angle}${hemisphere('EWO')}`,
    'i'
  );
const IN_DECIMALS = pair(DECIMAL);
const IN_DEGREES = pair(DEGREES);

const isSouthOrWest = (...letters: readonly (string | undefined)[]): boolean =>
  letters.some(letter => letter !== undefined && /[sw]/i.test(letter));
/** Decimal degrees from degrees, minutes and seconds. South and west are negative. */
function angleOf(isNegative: boolean, degrees = '0', minutes = '0', seconds = '0'): number {
  const angle = Number(degrees) + Number(minutes) / 60 + Number(seconds) / 3600;
  return isNegative ? -angle : angle;
}
const validPosition = (lat: number, lon: number): LatLon | null =>
  Math.abs(lat) <= 85 && Math.abs(lon) <= 180 ? { lat, lon } : null;

export function placeIn(text: string): LatLon | null {
  const decimals = IN_DECIMALS.exec(text);
  if (decimals) {
    const [, ns, lat, ns2, ew, lon, ew2] = decimals;
    return validPosition(angleOf(isSouthOrWest(ns, ns2), lat), angleOf(isSouthOrWest(ew, ew2), lon));
  }
  const degrees = IN_DEGREES.exec(text);
  if (!degrees) return null;
  const [, ns, a, b, c, ns2, ew, d, e, g, ew2] = degrees;
  return validPosition(angleOf(isSouthOrWest(ns, ns2), a, b, c), angleOf(isSouthOrWest(ew, ew2), d, e, g));
}
