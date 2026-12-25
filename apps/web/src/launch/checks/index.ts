/** Checks: every reason behind the call, for every hour of the day, with its number at the orange line. */
import { lackOf, valueOf, type Airspace, type Landing, type Reading } from '@av/feed';
import { roomOver, type Spot } from '@av/pilot';
import { escapeText } from '@av/ui';
import { S } from '../../core/state.ts';
import { dayOf } from '../../core/time.ts';
import { dayLooks, landingAt, shutAt, zonesOver } from '../../core/world.ts';
import { chart, EDGE, GUTTER, hoursOn, nowOn, rule, sign } from '../../paint/chart.ts';
import { text } from '../../paint/text.ts';
import { zoneInk, zoneWords } from '../../paint/zones.ts';
import { blankRow, verdictOf, type Day, type Row } from './row.ts';
import { climbRow, cloudRow, rainRow } from './sky.ts';
import { launchWind, valleyWind, windAbove, windShear } from './wind.ts';

const TOP = 4;
/** Between two rows, and from a row to the line under it, px. */
const GAP = 7;
const TO_RULE = 2.5;

/** Airspace that starts at the ground: the same all day, one tap shows it from the side. */
function zoneRow(day: Day, zone: Airspace): Row {
  const { w } = day;
  const high = 23;
  const name = escapeText(zone.name);
  const heights = zoneWords(zone, roomOver(zone, day.spot.alt), true);
  const style = { size: 13.5, color: '#fff' };
  return {
    high,
    draw: y => ({
      art:
        sign('air', y, high, name, verdictOf(day, ['air'])) +
        `<g data-act="zone:${escapeText(zone.id)}" role="button" aria-label="${name} from the side" class="tap"><rect x="${GUTTER}" y="${y + 1}" width="${w - EDGE - GUTTER}" height="${high - 2}" rx="5" fill="${zoneInk(zone)}"/>${text(GUTTER + 9, y + high / 2 + 5, name, { ...style, weight: 720 })}${text(w - EDGE - 9, y + high / 2 + 5, heights, { ...style, align: 'end', weight: 760 })}</g>`,
      number: ''
    })
  };
}
function landingRow(day: Day, landing: Reading<Landing | null>): readonly Row[] {
  if (landing.state === 'blank') return [blankRow(day, 'flag', 'Wind at the landing')];
  const field = valueOf(landing);
  return field ? [valleyWind(day, field)] : [];
}
/** A tow field has no ridge and no valley; there the wind just above the ground counts. */
function rowsOf(day: Day): readonly Row[] {
  const { spot } = day;
  const zone = shutAt(spot);
  const landing = landingAt(spot);
  return [
    launchWind(day),
    cloudRow(day),
    rainRow(day),
    ...(spot.flat ? [windShear(day)] : []),
    ...(zone ? [zoneRow(day, zone)] : []),
    ...(lackOf(zonesOver(spot.at))?.state === 'blank' ? [blankRow(day, 'air', 'Airspace')] : []),
    windAbove(day),
    ...(spot.flat ? [] : landingRow(day, landing)),
    climbRow(day)
  ];
}
export function checksChart(spot: Spot, w: number): string {
  const midnight = dayOf(S.t) * 24;
  const looks = dayLooks(spot, dayOf(S.t));
  const now = nowOn(w);
  const rows = rowsOf({ spot, midnight, looks, here: looks[now.i]!, now, w, hours: hoursOn(w) });
  let y = TOP;
  const drawn = rows.map(row => {
    const top = y;
    y += row.high + GAP;
    return { ...row.draw(top), line: rule(top + row.high + TO_RULE, w) };
  });
  return chart(
    w,
    y - 2,
    `Checks for ${escapeText(spot.name)}`,
    () => drawn.map(({ art, line }) => art + line).join(''),
    {
      over: drawn.map(({ number }) => number).join('')
    }
  );
}
