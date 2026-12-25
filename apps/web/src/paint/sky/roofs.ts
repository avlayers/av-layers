/** Airspace in the sky of a day. The chip sits inside it, at the edge you would meet, and opens the cut through it. */
import type { Airspace } from '@av/feed';
import { shapes } from '@av/sky';
import { f } from '@av/sky/math';
import { escapeText } from '@av/ui';
import { heightText, U, zonesAt } from '../../core/world.ts';
import { zoneInk, zoneTag } from '../picture.ts';
import { GUTTER, text } from '../text.ts';
import type { Paper } from './paper.ts';

const LETTER = 7.4;
function roof({ spot, scale: { lo, hi }, w, y }: Paper, zone: Airspace): string {
  const { altitude } = U();
  /* what starts at the ground is met at its top, everything else from below */
  const isOnGround = zone.low <= lo + 80;
  const top = Math.max(0, y(Math.min(zone.high, hi)));
  const bottom = y(isOnGround ? lo : zone.low);
  const edge = isOnGround ? top : bottom;
  const ink = zoneInk(zone);
  const { dash } = shapes.ZONES[zone.kind];
  const name = escapeText(zone.name);
  const words = zoneTag(zone) + (isOnGround ? `0–${heightText(zone.high, spot)}` : heightText(zone.low, spot));
  const reach = isOnGround ? `from the ground to ${altitude(zone.high)}` : `from ${altitude(zone.low)}`;
  const wide = words.length * LETTER + 14;
  const chip = isOnGround ? Math.min(edge + 5, bottom - 26) : edge - 25;
  const isOpen = isOnGround && zone.high >= hi;
  const line =
    `<path d="M${GUTTER} ${f(edge + (isOnGround ? 3 : -3))}H${w}" stroke="${ink}" stroke-width="6" stroke-opacity=".2"/>` +
    `<path d="M${GUTTER} ${f(edge)}H${w}" stroke="${ink}" stroke-width="2"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
  return (
    `<rect x="${GUTTER}" y="${f(top)}" width="${f(w - GUTTER)}" height="${f(bottom - top)}" fill="${ink}" fill-opacity=".07"/>` +
    (isOpen ? '' : line) +
    `<g data-act="zone:${name}" role="button" aria-label="${name}, ${reach}" class="tap">` +
    `<rect x="${f(w - wide - 5)}" y="${f(chip)}" width="${f(wide)}" height="21" rx="6" fill="${ink}"/>` +
    `${text(w - 5 - wide / 2, chip + 15.5, words, { align: 'middle', size: 13.5, weight: 760, color: '#fff' })}</g>`
  );
}
export function roofs(paper: Paper): string {
  const { lo, hi } = paper.scale;
  return zonesAt(paper.spot.at)
    .filter(zone => zone.low < hi - 60 && zone.high > lo + 80)
    .map(zone => roof(paper, zone))
    .join('');
}
