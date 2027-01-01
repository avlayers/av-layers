/** The scale of heights: numbers in the gutter, lines across the sky, and a dotted line at launch. */
import { compact, signed } from '@av/pilot';
import { f } from '@av/air/math';
import { path, rect, words } from '@av/sky/svg';
import type { Paper } from './paper.ts';
import { GUTTER } from './sheet.ts';
import { ticksOn } from './ticks.ts';

interface Tick {
  readonly z: number;
  readonly text: string;
}
function ticksOf({ view: { format, from }, spot: { alt }, scale: { lo, hi, flat }, y }: Paper): readonly Tick[] {
  const { axis: short, lowTicks, up: fine } = format;
  if (flat) return lowTicks.map(up => ({ z: alt + up, text: compact(signed(up, fine)) }));
  if (from === null) return ticksOn(format, lo, y, lo + 60, hi).map(z => ({ z, text: short(z) }));
  return ticksOn(format, lo, y, lo - alt, hi - alt).flatMap(up =>
    up ? [{ z: alt + up, text: signed(up, short) }] : []
  );
}
/** Lines start at `from`, px. */
export function axis(paper: Paper, from: number): string {
  const { spot, scale, w, y } = paper;
  const launch = y(spot.alt);
  /* The windsock and the launch height share the gutter above the line. */
  const isFree = (at: number): boolean => scale.flat || at - launch > 14 || launch - at > 37;
  const ticks = ticksOf(paper)
    .filter(({ z }) => z > scale.lo + 60 && z < scale.hi - 40)
    .map(({ z, text }) => ({ at: y(z), text }));
  const lines = ticks.map(({ at }) => `M${from} ${f(at)}H${w}`).join('');
  const numbers = ticks
    .filter(({ at }) => isFree(at))
    .map(({ at, text }) => words('axis-number', GUTTER - 4, at + 4.5, text, { size: 'xs', anchor: 'end' }));
  return path('grid-line', lines) + numbers.join('');
}
export function launchLine({ view: { format, from: zero }, spot, scale, w, y }: Paper, from: number): string {
  if (scale.flat) return '';
  const at = y(spot.alt);
  const text = zero === null ? compact(format.height(spot.alt)) : '0';
  const number = words('number', GUTTER - 9, at - 8, text, { size: 'xs', anchor: 'end' });
  return path('launch-line', `M${from} ${f(at)}H${w}`) + number;
}
/** A tap on the scale switches between heights above the ground at launch and above the sea. */
export function axisButton({ view: { from }, h, scale, hits }: Paper, width: number): string {
  const area = { width, height: h };
  if (scale.flat) return rect('touch', area, { hold: 'Heights above the field' });
  const label = from === null ? 'Heights MSL' : 'Heights AGL';
  hits?.push({ act: 'above', label, box: area });
  return '';
}
