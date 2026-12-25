/** What every cut through the air from the side shares: airspace along a line, and the ground under it. */
import type { Airspace } from '@av/feed';
import { inRing, type Pos } from '@av/pilot';
import { shapes } from '@av/sky';
import { f } from '@av/sky/math';
import { isDark } from '../core/state.ts';
import { U } from '../core/world.ts';
import { zoneInk, zoneTag } from './picture.ts';
import { INK, text } from './text.ts';

/** A place on a line, metres from its start. */
export interface Along {
  readonly metres: number;
  readonly at: Pos;
}
interface Paper {
  x(metres: number): number;
  y(z: number): number;
  readonly h: number;
}
/** Narrower or lower than this a band is not drawn, and has no room for its height, px. */
const LEAST = 3;
const ROOMY = { wide: 34, high: 17 };
function band(zone: Airspace, from: number, to: number, { x, y, h }: Paper): string {
  /* a glide is drawn from right to left */
  const [left, right] = [x(from), x(to)].sort((a, b) => a - b) as [number, number];
  const top = Math.max(0, y(zone.high));
  const low = Math.min(h, y(zone.low));
  const [wide, high] = [right - left, low - top];
  if (high < LEAST || wide < LEAST) return '';
  const ink = zoneInk(zone);
  const { dash } = shapes.ZONES[zone.kind];
  const words = `${zoneTag(zone)}${U().height(zone.low).replace(',', '')}`;
  const style = { align: 'middle', size: 12, weight: 740, color: isDark() ? INK : ink } as const;
  const name = wide > ROOMY.wide && high > ROOMY.high ? text((left + right) / 2, low - 5, words, style) : '';
  return `<rect x="${f(left)}" y="${f(top)}" width="${f(wide)}" height="${f(high)}" fill="${ink}" fill-opacity=".12" stroke="${ink}" stroke-width="1.400"${dash ? ` stroke-dasharray="${dash}"` : ''}/>${name}`;
}
export type Span = readonly [from: number, to: number];
/** Where a line runs through an airspace, in metres along it. */
export function spansIn({ rings }: Airspace, line: readonly Along[]): readonly Span[] {
  const spans: Span[] = [];
  let from: number | null = null;
  for (const { metres, at } of line) {
    const isInside = rings.some(ring => inRing(at, ring));
    if (isInside) from ??= metres;
    else if (from !== null) {
      spans.push([from, metres]);
      from = null;
    }
  }
  if (from !== null) spans.push([from, line.at(-1)!.metres]);
  return spans;
}
/** Airspace along a line seen from the side: a band wherever the line runs through its ring, at its true heights. */
export const airAlong = (line: readonly Along[], zones: readonly Airspace[], paper: Paper): string =>
  zones
    .filter(({ kind }) => kind !== 'notice')
    .flatMap(zone => spansIn(zone, line).map(([from, to]) => band(zone, from, to, paper)))
    .join('');

/** The ground from the side, out to both edges and down to the bottom of the paper. */
export function groundPath(points: readonly (readonly [x: number, y: number])[], w: number, h: number): string {
  const line = points.map(([x, y]) => `L${f(x)} ${f(y)}`).join('');
  return `<path d="M-2 ${h + 2}V${f(points[0]![1])}${line}L${w + 2} ${f(points.at(-1)![1])}V${h + 2}Z" fill="var(--wm-ground)" stroke="#2f4a40" stroke-width="1.300" stroke-opacity=".55" stroke-linejoin="round"/>`;
}
