/** The launch itself: whether it is open, its daylight, and the airspace that starts at its ground. */
import { lackOf, type Airspace } from '@av/feed';
import { checkOf, limitsOver, REASONS } from '@av/pilot';
import { rect, words } from '@av/sky/svg';
import { airspaceAt, zonesOver } from '../../core/airspace.ts';
import { whyMissing } from '../../core/lack.ts';
import { EDGE, GUTTER } from '../../paint/sheet.ts';
import { zoneChip, zoneWords } from '../../paint/zones.ts';
import { blankRow, failedRow, HIGH, type Day, type MakeRow, type Row } from './row.ts';
import { signOf } from './value.ts';

/** Only for a launch that is closed, or whose status is not listed. */
export const siteRow: MakeRow = ({ here, w }, ids) => {
  const { verdict, reason } = checkOf(here.call, ids) ?? {};
  if (!reason) return null;
  const { icon, name } = REASONS[reason];
  return {
    high: HIGH,
    icon,
    name,
    value: null,
    base: 0,
    draw(y) {
      const isKnown = verdict !== 'unknown';
      const box = { x: GUTTER, y: y + 1, width: w - EDGE - GUTTER, height: HIGH - 2, round: 4 };
      const line = { size: 'sm', verdict: isKnown ? verdict : undefined } as const;
      return (
        rect(isKnown ? 'hour-box' : 'hour-box unknown', box, { verdict }) +
        words('on-plate', GUTTER + 9, y + HIGH / 2 + 5, name, line)
      );
    }
  };
};
/** Only for a day with dark hours on the time bar. */
export const lightRow: MakeRow = (day, ids) => {
  const reason = checkOf(day.here.call, ids)?.reason;
  /* no tick beside the moon: it would read as a good night */
  return failedRow(day, ids, { icon: 'moon', name: 'Daylight', value: reason ? signOf(reason) : null });
};

function chipRow({ w, spot }: Day, zone: Airspace): Row {
  const room = limitsOver(zone, spot.alt);
  const heights = zoneWords(zone, room, true, spot);
  return {
    high: HIGH,
    icon: 'air',
    name: zone.name,
    value: null,
    base: 0,
    draw(y) {
      const box = { x: GUTTER, y: y + 1, width: w - EDGE - GUTTER, height: HIGH - 2, round: 5 };
      const line = y + HIGH / 2 + 5;
      const art =
        rect('zone-plate', box, { zone: zone.kind }) +
        words('on-zone', GUTTER + 9, line, zone.name, { size: 'sm' }) +
        words('on-zone', w - EDGE - 9, line, heights, { size: 'sm', anchor: 'end' });
      return zoneChip(zone, room, true, art);
    }
  };
}
export const zoneRow: MakeRow = day => {
  const zone = airspaceAt(day.spot);
  if (zone) return chipRow(day, zone);
  const missing = whyMissing(lackOf(zonesOver(day.spot.at)));
  return missing && blankRow(day, 'air', 'Airspace', missing);
};
