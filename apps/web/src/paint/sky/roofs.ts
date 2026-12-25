/** Airspace in the sky of a day. The chip sits inside it, at the edge you would meet, and opens the cut through it. */
import { valueOf, type Airspace } from '@av/feed';
import { roomOver } from '@av/pilot';
import { shapes } from '@av/sky';
import { f } from '@av/sky/math';
import { escapeText } from '@av/ui';
import { heightText, U, zonesOver } from '../../core/world.ts';
import { GUTTER, text } from '../text.ts';
import { zoneInk, zoneWords } from '../zones.ts';
import type { Paper } from './paper.ts';

const LETTER = 7.4;
/** How far a zone has to reach over the bottom of the paper, and under its top, m. */
const LEAST = { over: 80, under: 60 };
function roof({ spot, scale: { lo, hi }, w, y }: Paper, zone: Airspace): string {
  const room = roomOver(zone, spot.alt);
  const [low, high] = room;
  if (low >= hi - LEAST.under || high <= lo + LEAST.over) return '';
  const { altitude } = U();
  /* what starts at the ground is met at its top, everything else from below */
  const isOnGround = low <= lo + LEAST.over;
  const top = Math.max(0, y(Math.min(high, hi)));
  const bottom = y(isOnGround ? lo : low);
  const edge = isOnGround ? top : bottom;
  const ink = zoneInk(zone);
  const { dash } = shapes.ZONES[zone.kind];
  const name = escapeText(zone.name);
  const words = zoneWords(zone, room, isOnGround, z => heightText(z, spot));
  const reach = isOnGround ? `from the ground to ${altitude(high)}` : `from ${altitude(low)}`;
  const wide = words.length * LETTER + 14;
  const chip = isOnGround ? Math.min(edge + 5, bottom - 26) : edge - 25;
  const isOpen = isOnGround && high >= hi;
  const line =
    `<path d="M${GUTTER} ${f(edge + (isOnGround ? 3 : -3))}H${w}" stroke="${ink}" stroke-width="6" stroke-opacity=".2"/>` +
    `<path d="M${GUTTER} ${f(edge)}H${w}" stroke="${ink}" stroke-width="2"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
  return (
    `<rect x="${GUTTER}" y="${f(top)}" width="${f(w - GUTTER)}" height="${f(bottom - top)}" fill="${ink}" fill-opacity=".07"/>` +
    (isOpen ? '' : line) +
    `<g data-act="zone:${escapeText(zone.id)}" role="button" aria-label="${name}, ${reach}" class="tap">` +
    `<rect x="${f(w - wide - 5)}" y="${f(chip)}" width="${f(wide)}" height="21" rx="6" fill="${ink}"/>` +
    `${text(w - 5 - wide / 2, chip + 15.5, words, { align: 'middle', size: 13.5, weight: 760, color: '#fff' })}</g>`
  );
}
export const roofs = (paper: Paper): string =>
  (valueOf(zonesOver(paper.spot.at)) ?? []).map(zone => roof(paper, zone)).join('');
