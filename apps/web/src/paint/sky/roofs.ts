/** Airspace in the sky of a day. Its chip is inside the zone, at the edge one would reach, and opens the cut through it. */
import { valueOf, type Airspace } from '@av/feed';
import { limitsOver } from '@av/pilot';
import { shapes } from '@av/sky';
import { f } from '@av/sky/math';
import { group, path, rect, words } from '@av/sky/svg';
import { zonesOver } from '../../core/airspace.ts';
import { format, heightText } from '../../core/format.ts';
import { GUTTER } from '../sheet.ts';
import { zoneWords } from '../zones.ts';
import type { Paper } from './paper.ts';

/** A zone has to reach at least this far above the lower edge and below the upper one, m. */
const MIN = { over: 80, under: 60 };
function roof({ spot, scale: { lo, hi }, w, y }: Paper, zone: Airspace): string {
  const room = limitsOver(zone, spot.alt);
  const [low, high] = room;
  if (low >= hi - MIN.under || high <= lo + MIN.over) return '';
  const { altitude } = format();
  /* from above for a zone on the ground, from below for every other one */
  const isOnGround = low <= lo + MIN.over;
  const top = Math.max(0, y(Math.min(high, hi)));
  const bottom = y(isOnGround ? lo : low);
  const edge = isOnGround ? top : bottom;
  const is = { zone: zone.kind };
  const text = zoneWords(zone, room, isOnGround, z => heightText(z, spot));
  const reach = `${isOnGround ? `from the ground to ${altitude(high)}` : `from ${altitude(low)}`} above the sea`;
  const wide = shapes.widthOf(text, 'sm') + 14;
  const chip = isOnGround ? Math.min(edge + 5, bottom - 26) : edge - 25;
  const isOpen = isOnGround && high >= hi;
  const line =
    path('airspace-band', `M${GUTTER} ${f(edge + (isOnGround ? 3 : -3))}H${w}`, is) +
    path('airspace-edge', `M${GUTTER} ${f(edge)}H${w}`, is);
  const name =
    rect('zone-plate', { x: w - wide - 5, y: chip, width: wide, height: 21, round: 6 }, is) +
    words('on-zone', w - 5 - wide / 2, chip + 15.5, text, { size: 'sm', anchor: 'middle' });
  return (
    rect('airspace-area', { x: GUTTER, y: top, width: w - GUTTER, height: bottom - top }, is) +
    (isOpen ? '' : line) +
    group('zone-chip tap', name, { act: `zone:${zone.id}`, hold: `${zone.name}, ${reach}` })
  );
}
export const roofs = (paper: Paper): string =>
  (valueOf(zonesOver(paper.spot.at)) ?? []).map(zone => roof(paper, zone)).join('');
