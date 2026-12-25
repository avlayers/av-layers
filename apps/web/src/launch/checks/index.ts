/** Checks: every reason behind the call, for every hour of the day, with its number at the orange line. */
import { valueOf, type Airspace } from '@av/feed';
import type { Spot } from '@av/pilot';
import { escapeText } from '@av/ui';
import { S } from '../../core/state.ts';
import { dayOf } from '../../core/time.ts';
import { dayLooks, landingAt, shutAt, U } from '../../core/world.ts';
import { chart, EDGE, GUTTER, hoursOn, nowOn, rule, sign } from '../../paint/chart.ts';
import { zoneInk, zoneTag } from '../../paint/picture.ts';
import { text } from '../../paint/text.ts';
import { verdictOf, type Day, type Row } from './row.ts';
import { climbRow, cloudRow, rainRow } from './sky.ts';
import { launchWind, leeWind, noLanding, valleyWind, windShear } from './wind.ts';

const TOP = 4;
/** Between two rows, and from a row to the line under it, px. */
const GAP = 7;
const TO_RULE = 2.5;

/** Airspace that starts at the ground: the same all day, one tap shows it from the side. */
function zoneRow(day: Day, zone: Airspace): Row {
  const { w } = day;
  const high = 23;
  const name = escapeText(zone.name);
  const heights = `${zoneTag(zone)}0–${U().height(zone.high)}`;
  const style = { size: 13.5, color: '#fff' };
  return {
    high,
    draw: y => ({
      art:
        sign('air', y, high, name, verdictOf(day, 'air')) +
        `<g data-act="zone:${name}" role="button" aria-label="${name} from the side" class="tap"><rect x="${GUTTER}" y="${y + 1}" width="${w - EDGE - GUTTER}" height="${high - 2}" rx="5" fill="${zoneInk(zone)}"/>${text(GUTTER + 9, y + high / 2 + 5, name, { ...style, weight: 720 })}${text(w - EDGE - 9, y + high / 2 + 5, heights, { ...style, align: 'end', weight: 760 })}</g>`,
      number: ''
    })
  };
}
/** A tow field has no ridge and no valley; there the wind just above the ground counts. */
function rowsOf(day: Day): readonly Row[] {
  const { spot } = day;
  const zone = shutAt(spot);
  const answer = landingAt(spot);
  const landing = valueOf(answer);
  const isBlank = answer.state === 'blank';
  return [
    launchWind(day),
    cloudRow(day),
    rainRow(day),
    ...(spot.flat ? [windShear(day)] : []),
    ...(zone ? [zoneRow(day, zone)] : []),
    ...(spot.flat ? [] : [leeWind(day)]),
    ...(landing && !spot.flat ? [valleyWind(day, landing)] : []),
    ...(isBlank && !spot.flat ? [noLanding(day)] : []),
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
