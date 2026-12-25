/**
 * One measured wind, drawn. A streamer seen from above says three things without a rainbow: which way (it points downwind), how strong
 * (its length, a gap for each 10 km/h, a thread out to the gusts) and how old (solid when fresh, hollow when ageing, a dotted ring when stale).
 */
import { INK } from '../ink.ts';
import { clamp, f, KMH } from '../math.ts';

export interface Measured {
  /** m/s. null means not reported, never 0. */
  readonly speed: number | null;
  readonly gust: number | null;
  /** Degrees it blows from; null when calm or the vane is out. */
  readonly from: number | null;
}
export type Fresh = 'live' | 'aging' | 'stale';

interface LiveLook {
  /** Stronger than the pilot allows. */
  readonly over?: boolean;
  readonly size?: number;
  readonly ink?: string;
  readonly paper?: string;
}
/** km/h beyond which the streamer grows no longer. */
const LONGEST = 65;
/** How far down the streamer a speed is, from the pole. */
const along = (kmh: number): number => 8 + clamp(kmh, 0, LONGEST) * 0.56;

/** Gaps across the streamer, one for every 10 km/h. */
function gapsOf(kmh: number): string {
  let d = '';
  for (let v = 10; v < Math.min(kmh, LONGEST) - 2; v += 10) {
    const half = 4.4 - (2.5 * along(v)) / along(kmh);
    d += `M${f(along(v))} ${f(-half)}V${f(half)}`;
  }
  return d;
}
/** The mark, centred on the station. Works from 28 px on a map to a large one on a card. */
export function streamer(
  x: number,
  y: number,
  { speed, gust, from }: Measured,
  fresh: Fresh,
  { over = false, size = 1, ink: own = INK.ink, paper = INK.paper }: LiveLook = {}
): string {
  const ink = over ? INK.no : own;
  const place = (art: string, turn = '') =>
    `<g transform="translate(${f(x)} ${f(y)})${turn} scale(${f(size)})">${art}</g>`;
  if (fresh === 'stale' || speed === null)
    return place(
      `<circle r="3.200" fill="${paper}" stroke="${ink}" stroke-width="1.500" stroke-opacity=".55" stroke-dasharray="1.600 1.800"/>`
    );
  const solid = fresh === 'live';
  const eye = `<circle r="1.700" fill="${solid ? paper : ink}"/>`;
  const kmh = speed * KMH;
  if (kmh < 2 || from === null)
    return place(`<circle r="6.500" fill="${paper}" stroke="${ink}" stroke-width="${solid ? 2.4 : 1.5}"/>${eye}`);
  const long = along(kmh);
  const tip = gust === null ? 0 : along(gust * KMH);
  /* round at the station, thin downwind, a thread out to the gusts */
  const body = `M0 -4.400L${f(long)} -1.900A1.900 1.900 0 0 1 ${f(long)} 1.900L0 4.400A4.400 4.400 0 1 1 0 -4.400Z`;
  const thread = tip > long + 4 ? `M${f(long + 2)} 0H${f(tip)}` : '';
  const gaps = gapsOf(kmh);
  const parts = [
    `<path d="${body}${thread}" fill="none" stroke="${paper}" stroke-width="4" stroke-linejoin="round" stroke-linecap="round" stroke-opacity=".92"/>`,
    thread &&
      `<path d="${thread}" stroke="${ink}" stroke-width="1.500" stroke-linecap="round" stroke-dasharray=".5 3.200"/><circle cx="${f(tip)}" r="1.500" fill="${ink}"/>`,
    `<path d="${body}" fill="${solid ? ink : paper}" stroke="${ink}" stroke-width="1.400" stroke-linejoin="round"/>`,
    gaps && `<path d="${gaps}" stroke="${solid ? paper : ink}" stroke-width="1.600"/>`,
    eye
  ];
  return place(parts.join(''), ` rotate(${Math.round(from + 90)})`);
}
