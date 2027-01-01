/** Normalize signs before looking for a number in pasted text or a map link. */
export const coordinateText = (text: string): string => text.replace(/[−﹣－]/g, '-');

/** Decimal degrees from numeric captures. Only the last part may be fractional. */
export function decimalDegrees(degrees: string, minutes = '0', seconds?: string, hemisphere?: string): number {
  const min = Number(minutes), sec = Number(seconds ?? 0);
  if (min >= 60 || sec >= 60 || (seconds !== undefined && minutes.includes('.'))) return Number.NaN;
  const magnitude = Math.abs(Number(degrees)) + min / 60 + sec / 3600;
  if (magnitude === 0) return 0;
  return degrees.startsWith('-') || (hemisphere && /[sw]/i.test(hemisphere)) ? -magnitude : magnitude;
}
