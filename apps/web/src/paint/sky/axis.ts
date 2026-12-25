/** The scale of heights: numbers in the gutter, faint lines across the sky, and the dotted line at launch. */
import { signed } from '@av/pilot';
import { f } from '@av/sky/math';
import { S } from '../../core/state.ts';
import { U } from '../../core/world.ts';
import { GUTTER, INK, SKY_LOW, text } from '../text.ts';
import type { Paper } from './paper.ts';

interface Tick {
  readonly z: number;
  readonly words: string;
}
const FLAT_TICKS = [100, 300, 500, 1000, 2000] as const;
/** Thousands of metres above launch. */
const ABOVE_LAUNCH = [-1, 1, 2, 3] as const;
const plain = (number: string): string => number.replace(',', '');
function ticksOf({ spot, scale: { lo, hi, flat } }: Paper): readonly Tick[] {
  const format = U();
  if (flat) return FLAT_TICKS.map(up => ({ z: spot.alt + up, words: plain(format.up(up)) }));
  if (!S.above) return format.ticks(lo + 60, hi).map(z => ({ z, words: format.axis(z) }));
  return ABOVE_LAUNCH.map(thousands => {
    const up = thousands * 1000;
    return { z: spot.alt + up, words: signed(up, format.axis) };
  });
}
/** Lines start at `from`, px; the numbers fade away while the day turns into the week. */
export function axis(paper: Paper, from: number, fade: number): string {
  const { spot, scale, w, y } = paper;
  const launch = y(spot.alt);
  /* the number of the launch stands just above its line and needs its room */
  const isFree = (at: number): boolean => scale.flat || at - launch > 14 || launch - at > 25;
  return ticksOf(paper)
    .filter(({ z }) => z > scale.lo + 60 && z < scale.hi - 40)
    .map(({ z, words }) => {
      const at = y(z);
      const number = `<g opacity="${f(fade)}">${text(GUTTER - 7, at + 4.5, words, { align: 'end', halo: SKY_LOW })}</g>`;
      return `<path d="M${from} ${f(at)}H${w}" stroke="${INK}" stroke-opacity=".12"/>${isFree(at) ? number : ''}`;
    })
    .join('');
}
export function launchLine({ spot, scale, w, y }: Paper, from: number, hasNumber: boolean): string {
  if (scale.flat) return '';
  const at = y(spot.alt);
  const words = S.above ? '0' : plain(U().height(spot.alt));
  const number = text(GUTTER - 9, at - 8, words, { align: 'end', color: INK, weight: 780, halo: SKY_LOW });
  return `<path d="M${from} ${f(at)}H${w}" stroke="${INK}" stroke-width="1.700" stroke-dasharray=".5 5.500" stroke-linecap="round"/>${hasNumber ? number : ''}`;
}
/** A tap on the scale counts heights from launch, or from the sea again. */
export const axisButton = ({ h }: Paper, w: number): string =>
  `<rect width="${w}" height="${h}" fill="#fff" fill-opacity="0" data-act="above" data-hold="${S.above ? 'Heights above launch' : 'Heights above the sea'}" class="tap"/>`;
