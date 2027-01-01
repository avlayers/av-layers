/** Reads a position from text: decimal degrees, degrees and minutes, or the link of another map. */
import { coordinateText, decimalDegrees } from '@av/client/coordinates';
import { validPosition, type LatLon } from '@av/pilot';

/** The letter of the hemisphere, before or after its number. `O` is east in German. */
const BEFORE_NS = String.raw`(?:(?<![\p{L}\p{M}\d_/\-–—])(?<![\p{L}\p{M}]['’])([NS])(?![\p{L}\p{M}_])\s*)?`;
const AFTER_NS = String.raw`(?:\s*(?<![\p{L}\p{M}_])([NS])(?![\p{L}\p{M}\d_]))?`;
const BEFORE_EWO = String.raw`(?:(?<![\p{L}\p{M}\d_])([EWO])(?![\p{L}\p{M}_])\s*)?`;
const AFTER_EWO = String.raw`(?:\s*(?<![\p{L}\p{M}_])([EWO])(?![\p{L}\p{M}\d_/\-–—]|['’][\p{L}\p{M}]))?`;
const BOUND = String.raw`(?!\d|\.(?:\d|\.))`;
/* Match the sign with its number. Scanning prose must never skip a separated sign or a dash. */
const START = String.raw`(?=[+\d-])(?<![\d.])(?<![+\p{Dash}]\s*)`;
const DECIMAL = String.raw`${START}([+-]?\d{1,3}\.\d+)${BOUND}(?:\s*°)?`;
const PART = String.raw`(\d{1,2}(?:\.\d+)?)${BOUND}`;
/* A number after minutes starts either complete seconds or the next coordinate in degrees. */
const SECONDS = String.raw`(?:\s*['′’])?\s*${PART}\s*(?:["″”]|'')`;
const MINUTES_ONLY = String.raw`(?:\s*['′’])?(?!\s*(?:['′’"″”]|[+-]?\d+(?!\d|\s*°)))`;
const DEGREES = String.raw`${START}([+-]?\d{1,3})\s*°\s*${PART}(?:${SECONDS}|${MINUTES_ONLY})`;
const pair = (angle: string): RegExp =>
  new RegExp(`${BEFORE_NS}${angle}${AFTER_NS}[\\s,;/]+${BEFORE_EWO}${angle}${AFTER_EWO}`, 'iu');
const IN_DECIMALS = pair(DECIMAL);
const IN_DEGREES = pair(DEGREES);

/** Decimal degrees from degrees, minutes and seconds. South and west are negative. */
function angleOf(
  prefix: string | undefined,
  suffix: string | undefined,
  degrees = '0',
  minutes?: string,
  seconds?: string
): number | null {
  if (prefix && suffix) return null;
  const letter = prefix ?? suffix;
  if (letter && degrees.startsWith('-') && /[neo]/i.test(letter)) return null;
  if (letter && degrees.startsWith('+') && /[sw]/i.test(letter)) return null;
  return decimalDegrees(degrees, minutes, seconds, letter);
}

function positionOf(lat: number | null, lon: number | null): LatLon | null {
  return lat === null || lon === null ? null : validPosition(lat, lon);
}

export function placeIn(query: string): LatLon | null {
  const text = coordinateText(query);
  const decimals = IN_DECIMALS.exec(text);
  if (decimals) {
    const [, ns, lat, ns2, ew, lon, ew2] = decimals;
    return positionOf(angleOf(ns, ns2, lat), angleOf(ew, ew2, lon));
  }
  const degrees = IN_DEGREES.exec(text);
  if (!degrees) return null;
  const [, ns, a, b, c, ns2, ew, d, e, g, ew2] = degrees;
  return positionOf(angleOf(ns, ns2, a, b, c), angleOf(ew, ew2, d, e, g));
}
