/** Three wings that start together, on the hours of the bar: who is still out when it turns. */
import { valueOf } from '@av/feed';
import { landingVerdict, type Flight, type Verdict } from '@av/pilot';
import { f } from '@av/sky/math';
import { light } from '@av/tokens';
import { iconSvg } from '@av/ui';
import { NO_BAR, wetOf, type Bar } from '../core/bar.ts';
import { S } from '../core/state.ts';
import { dayOf, FIRST_HOUR, hourOf, HOURS } from '../core/time.ts';
import { fullHour, limitsNow, U } from '../core/world.ts';
import { chart, type Hours } from '../paint/chart.ts';
import { dots } from '../paint/hills.ts';
import { INK, SKY_LOW, text } from '../paint/text.ts';
import { weather } from '../paint/weather.ts';
import { wing } from '../paint/wing.ts';
import { airOf, flight, landsAt } from './flight.ts';

const HIGH = 172;
/** The first of the three lines, and from one to the next, px. */
const FIRST_LINE = 37;
const LINE = 51;
/** Free on the right of the last arrival, px. */
const RIGHT = 16;
/** The thin line starts this much later, h. */
const LATE = 0.75;
const TONES: Readonly<Record<Verdict, string>> = {
  ok: light.ok,
  care: light.care,
  no: light.no,
  unknown: 'var(--wm-ink-soft)'
};
/** Amber on a thin line needs to be darker. */
const thinTone = (verdict: Verdict): string => (verdict === 'care' ? '#c77700' : TONES[verdict]);

interface Hour {
  readonly bar: Bar;
  /** Somewhere on the line there is no forecast for it. */
  readonly isBlind: boolean;
  /** Too much wind to land at the end of the line. */
  readonly isWindy: boolean;
}
/** The weather along the line, and the wind at its end, for every hour of the day. */
function hoursAlong({ stretches }: Flight): readonly Hour[] {
  const { points } = S.route;
  const air = valueOf(airOf(points));
  const midnight = dayOf(S.t) * 24;
  return HOURS.map(hour => {
    const at = (place: (typeof points)[number]) => air?.near(place)?.at(fullHour(midnight + hour)) ?? null;
    const airs = stretches.map(({ middle }) => at(middle));
    const { u = null, v = null } = at(points.at(-1)!) ?? {};
    const wind = u === null || v === null ? null : Math.hypot(u, v);
    return {
      bar: { ...NO_BAR, sky: Math.max(...airs.map(wetOf)) as Bar['sky'] },
      isBlind: wind === null || airs.includes(null),
      isWindy: wind !== null && landingVerdict(limitsNow(), wind) !== 'ok'
    };
  });
}
/** Behind the lines: hours that end a flight red, hours with a windy landing amber, dots under those nobody knows. */
function behind(hours: readonly Hour[], { wide, at }: Hours): string {
  const columns = hours.map(({ bar, isBlind, isWindy }, i) => {
    const isStorm = bar.sky === 3;
    const left = at(HOURS[i]!) - wide / 2;
    const under = isBlind ? dots(left, left + wide, HIGH - 3, 3) : '';
    if (!isStorm && !isWindy) return under;
    const ink = isStorm ? light.no : light.care;
    return `<rect x="${f(left)}" width="${f(wide + 0.4)}" height="${HIGH}" fill="${ink}" fill-opacity=".2"/>${under}`;
  });
  const bars = hours.map(({ bar }) => bar);
  const windy = hours.findIndex(({ bar, isWindy }) => isWindy && bar.sky < 2);
  const flag = `<g transform="translate(${f(at(HOURS[windy] ?? 0) - 8)} 6)">${iconSvg('flag', 16, 2.5)}</g>`;
  return columns.join('') + weather(bars, at(FIRST_HOUR) - wide / 2, wide, 0, HIGH, false) + (windy < 0 ? '' : flag);
}

const clock = (t: number): string => U().clock(hourOf(t));
/** One wing: when it lands, and thin, when it lands after a later start. */
function lineOf(speed: number, y: number, w: number, { wide, at }: Hours): string {
  const { points } = S.route;
  const now = flight(points, S.t, speed);
  const late = flight(points, S.t + LATE, speed);
  if (!now || !late) return '';
  const { wind, units } = U();
  const start = at(hourOf(S.t));
  const arrive = (t: number): number => Math.min(w - RIGHT, start + (t - S.t) * wide);
  const lands = arrive(landsAt(now));
  const later = arrive(landsAt(late));
  const tone = TONES[now.verdict];
  const thin = thinTone(late.verdict);
  const turns = now.times
    .slice(1, -1)
    .map(arrive)
    .filter(x => x < w - RIGHT);
  const corners = turns.map(x => `<circle cx="${f(x)}" cy="${y}" r="2.600" fill="#fff"/>`);
  const strong = { size: 16, weight: 790, color: INK, halo: SKY_LOW };
  return (
    `<g data-hold="${wind(speed)} ${units.wind}, started 45 minutes later: down at ${clock(landsAt(late))}">` +
    `<path d="M${f(start)} ${y}H${f(later)}" stroke="#fff" stroke-width="5" stroke-opacity=".8"/><path d="M${f(start)} ${y}H${f(later - 5)}" stroke="${thin}" stroke-width="2.200"/>` +
    `<circle cx="${f(later)}" cy="${y}" r="4.600" fill="#fff" stroke="${thin}" stroke-width="2.400"/></g>` +
    `<path d="M${f(start)} ${y}H${f(lands)}" stroke="#fff" stroke-width="13" stroke-linecap="round" stroke-opacity=".85"/><path d="M${f(start)} ${y}H${f(lands)}" stroke="${tone}" stroke-width="9" stroke-linecap="round"/>` +
    `${corners.join('')}<g transform="translate(${f(lands)} ${y - 3})">${wing(1.7, tone)}</g>` +
    text(Math.min(lands + 20, w - 50), y - 13, clock(landsAt(now)), strong) +
    text(21, y + 6, wind(speed), { size: 17, weight: 780, color: INK, align: 'middle' })
  );
}
export function groupChart(flown: Flight, w: number): string {
  const hours = hoursAlong(flown);
  return chart(
    w,
    HIGH,
    'Each wing from start to landing',
    on => behind(hours, on) + S.route.group.map((speed, i) => lineOf(speed, FIRST_LINE + i * LINE, w, on)).join('')
  );
}
