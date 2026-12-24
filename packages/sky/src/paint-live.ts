/**
 * One measured wind, drawn. A streamer seen from above says three things without a rainbow: which way (it points downwind), how strong
 * (its length, a gap for each 10 km/h, a thread out to the gusts) and how old (solid when fresh, hollow when ageing, a dotted ring when stale).
 */
import { INK } from './ink.ts';
import { clamp, f } from './math.ts';

export interface Measured {
  /** m/s. null means not reported, never 0. */
  readonly speed: number | null;
  readonly gust: number | null;
  /** Degrees it blows from; null when calm or the vane is out. */
  readonly from: number | null;
}
export type Fresh = 'live' | 'aging' | 'stale';

interface LiveLook {
  readonly over?: boolean;
  readonly size?: number;
  readonly ink?: string;
  readonly paper?: string;
}
/** The mark, centred on the station. Works from 28 px on a map to a large one on a card. */
export function streamer(x: number, y: number, r: Measured, fresh: Fresh, o: LiveLook = {}): string {
  const z = o.size ?? 1,
    ink = o.over ? INK.no : (o.ink ?? INK.ink),
    paper = o.paper ?? INK.paper,
    kmh = (r.speed ?? 0) * 3.6;
  if (fresh === 'stale' || r.speed === null)
    return `<g transform="translate(${f(x)} ${f(y)}) scale(${f(z)})"><circle r="3.200" fill="${paper}" stroke="${ink}" stroke-width="1.500" stroke-opacity=".55" stroke-dasharray="1.600 1.800"/></g>`;
  const solid = fresh === 'live',
    eye = `<circle r="1.700" fill="${solid ? paper : ink}"/>`;
  if (kmh < 2 || r.from === null)
    return `<g transform="translate(${f(x)} ${f(y)}) scale(${f(z)})"><circle r="6.500" fill="${paper}" stroke="${ink}" stroke-width="${solid ? 2.4 : 1.5}"/>${eye}</g>`;
  /* a streamer on a pole, seen from above: round at the station, thin downwind, a gap for every 10 km/h, a thread out to the gusts */
  const at = (v: number) => 8 + clamp(v, 0, 65) * 0.56,
    L = at(kmh),
    half = (d: number) => 4.4 - (2.5 * d) / L,
    gust = r.gust === null ? 0 : at(r.gust * 3.6);
  const body = `M0 -4.400L${f(L)} -1.900A1.900 1.900 0 0 1 ${f(L)} 1.900L0 4.400A4.400 4.400 0 1 1 0 -4.400Z`,
    thread = gust > L + 4 ? `M${f(L + 2)} 0H${f(gust)}` : '';
  let gaps = '';
  for (let v = 10; v < Math.min(kmh, 65) - 2; v += 10) {
    const d = at(v);
    gaps += `M${f(d)} ${f(-half(d))}V${f(half(d))}`;
  }
  return `<g transform="translate(${f(x)} ${f(y)}) rotate(${Math.round(r.from + 90)}) scale(${f(z)})"><path d="${body}${thread}" fill="none" stroke="${paper}" stroke-width="4" stroke-linejoin="round" stroke-linecap="round" stroke-opacity=".92"/>${thread ? `<path d="${thread}" stroke="${ink}" stroke-width="1.500" stroke-linecap="round" stroke-dasharray=".5 3.200"/><circle cx="${f(gust)}" r="1.500" fill="${ink}"/>` : ''}<path d="${body}" fill="${solid ? ink : paper}" stroke="${ink}" stroke-width="1.400" stroke-linejoin="round"/>${gaps ? `<path d="${gaps}" stroke="${solid ? paper : ink}" stroke-width="1.600"/>` : ''}${eye}</g>`;
}
