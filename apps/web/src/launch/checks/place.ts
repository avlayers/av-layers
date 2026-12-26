/** The launch itself: whether it is open, its daylight, and the airspace that starts at its ground. */
import { lackOf, type Airspace } from '@av/feed';
import { checkOf, limitsOver, REASONS } from '@av/pilot';
import { group, rect, words } from '@av/sky/svg';
import { airspaceAt, zonesOver } from '../../core/airspace.ts';
import { heightText } from '../../core/format.ts';
import { EDGE, GUTTER } from '../../paint/sheet.ts';
import { zoneWords } from '../../paint/zones.ts';
import { blankRow, dot, hourBoxes, PASSED, signOf, verdictAt, type Day, type Row } from './row.ts';

const HIGH = 23;
/** Only for a launch that is closed, or whose status is not listed. */
export function siteRow({ here, w }: Day): Row | null {
  const { verdict, reason } = checkOf(here.call, ['site']) ?? {};
  if (!reason) return null;
  const { icon, name } = REASONS[reason];
  return {
    high: HIGH,
    icon,
    name,
    ids: ['site'],
    value: null,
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
}
/** Only for a day with dark hours on the time bar. */
export function lightRow(day: Day): Row | null {
  const { assessments, here, hours } = day;
  const isDark = assessments.map((_, i) => verdictAt(day, i, ['light']) !== null);
  if (!isDark.includes(true)) return null;
  const dots = (y: number): string => isDark.map((dark, i) => (dark ? '' : dot(hours.nth(i), y))).join('');
  const reason = checkOf(here.call, ['light'])?.reason;
  return {
    high: HIGH,
    icon: 'moon',
    name: 'Daylight',
    ids: ['light'],
    value: reason ? signOf(reason) : PASSED,
    draw: y => hourBoxes(day, ['light'], y, HIGH) + dots(y)
  };
}

/** A tap shows it from the side. */
function chipRow({ w, spot }: Day, zone: Airspace): Row {
  const heights = zoneWords(zone, limitsOver(zone, spot.alt), true, z => heightText(z, spot));
  return {
    high: HIGH,
    icon: 'air',
    name: zone.name,
    ids: ['air'],
    value: null,
    draw(y) {
      const box = { x: GUTTER, y: y + 1, width: w - EDGE - GUTTER, height: HIGH - 2, round: 5 };
      const line = y + HIGH / 2 + 5;
      const art =
        rect('zone-plate', box, { zone: zone.kind }) +
        words('on-zone', GUTTER + 9, line, zone.name, { size: 'sm' }) +
        words('on-zone', w - EDGE - 9, line, heights, { size: 'sm', anchor: 'end' });
      return group('zone-chip tap', art, { act: `zone:${zone.id}`, hold: `${zone.name} from the side` });
    }
  };
}
export function zoneRow(day: Day): Row | null {
  const zone = airspaceAt(day.spot);
  if (zone) return chipRow(day, zone);
  return lackOf(zonesOver(day.spot.at))?.state === 'blank' ? blankRow(day, 'air', 'Airspace') : null;
}
