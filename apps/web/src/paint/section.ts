/** What every cut through the air from the side shares: airspace along a line, and the ground under it. */
import type { Airspace } from '@av/feed';
import { binds, roomOver } from '@av/pilot';
import { shapes } from '@av/sky';
import { f } from '@av/sky/math';
import { isDark } from '../core/state.ts';
import { INK, text } from './text.ts';
import { bandOver, middleOf, piecesIn, zoneInk, zoneWords, type Along, type Piece } from './zones.ts';

type Paper = Parameters<typeof bandOver>[2];
/** Narrower or lower than this a band is not drawn, and lower than that it has no room for words, px. */
const LEAST = 3;
const WORDS_HIGH = 17;
const LETTER = 7;
function band(zone: Airspace, piece: Piece, paper: Paper): string {
  const { d, left, wide, top, low } = bandOver(zone, piece, paper);
  if (low - top < LEAST || wide < LEAST) return '';
  const ink = zoneInk(zone);
  const { dash } = shapes.ZONES[zone.kind];
  const { ground } = middleOf(piece);
  const room = roomOver(zone, ground);
  const words = zoneWords(zone, room, room[0] <= ground).replaceAll(',', '');
  const hasRoom = wide > words.length * LETTER + 6 && low - top > WORDS_HIGH;
  const style = { align: 'middle', size: 12, weight: 740, color: isDark() ? INK : ink } as const;
  return (
    `<path d="${d}" fill="${ink}" fill-opacity=".12" stroke="${ink}" stroke-width="1.400"${dash ? ` stroke-dasharray="${dash}"` : ''}/>` +
    (hasRoom ? text(left + wide / 2, low - 5, words, style) : '')
  );
}
/** Airspace along a line seen from the side: a band wherever the line runs through a zone, at its true heights. */
export const airAlong = (line: readonly Along[], zones: readonly Airspace[], paper: Paper): string =>
  zones
    .filter(binds)
    .flatMap(zone => piecesIn(zone, line).map(piece => band(zone, piece, paper)))
    .join('');

/** The ground from the side, out to both edges and down to the bottom of the paper. */
export function groundPath(points: readonly (readonly [x: number, y: number])[], w: number, h: number): string {
  const line = points.map(([x, y]) => `L${f(x)} ${f(y)}`).join('');
  return `<path d="M-2 ${h + 2}V${f(points[0]![1])}${line}L${w + 2} ${f(points.at(-1)![1])}V${h + 2}Z" fill="var(--wm-ground)" stroke="#2f4a40" stroke-width="1.300" stroke-opacity=".55" stroke-linejoin="round"/>`;
}
