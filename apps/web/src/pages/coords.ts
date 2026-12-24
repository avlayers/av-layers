/** A position in what somebody typed or pasted: decimals, degrees and minutes, or a link from a map. */
import type { LatLon } from '@av/pilot';

const DECIMAL = /(-?\d{1,2}\.\d+)[ ,;/]+(-?\d{1,3}\.\d+)/;
const MINUTES =
  /(\d{1,2})[°\s]+(\d{1,2})['′\s]+([\d.]+)?["″]?\s*([NS])?[\s,]+(\d{1,3})[°\s]+(\d{1,2})['′\s]+([\d.]+)?["″]?\s*([EWO])?/i;

export function placeIn(text: string): LatLon | null {
  const plain = DECIMAL.exec(text);
  if (plain) return valid(Number(plain[1]), Number(plain[2]));
  const [, a, b, c, ns, d, e, g, ew] = MINUTES.exec(text) ?? [];
  if (a === undefined || d === undefined) return null;
  const angle = (degrees: string, minutes = '0', seconds = '0') =>
    Number(degrees) + Number(minutes) / 60 + Number(seconds) / 3600;
  return valid(angle(a, b, c) * (/s/i.test(ns ?? '') ? -1 : 1), angle(d, e, g) * (/w/i.test(ew ?? '') ? -1 : 1));
}
const valid = (lat: number, lon: number): LatLon | null =>
  Math.abs(lat) <= 85 && Math.abs(lon) <= 180 ? { lat, lon } : null;
