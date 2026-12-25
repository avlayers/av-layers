/** Three wings of different speeds that start together, on the hours of the day, with the weather along the route. */
import { valueOf } from '@av/feed';
import { landingVerdict, windOnLanding, type Flight, type Pos } from '@av/pilot';
import { shapes } from '@av/sky';
import { f } from '@av/sky/math';
import { circle, group, path, placed, rect, words } from '@av/sky/svg';
import { NO_BAR, wetOf, type Bar } from '../core/bar.ts';
import { fullHour } from '../core/clock.ts';
import { format } from '../core/format.ts';
import { limitsNow } from '../core/limits.ts';
import { S } from '../core/state.ts';
import { dayOf, FIRST_HOUR, hourOf, HOURS } from '../core/time.ts';
import { chart, type Hours } from '../paint/chart.ts';
import { dots } from '../paint/hills.ts';
import { weather } from '../paint/weather.ts';
import { wing } from '../paint/wing.ts';
import { airOf, flight, landsAt, reliefOf } from './flight.ts';

const HIGH = 172;
/** The first of the three lines, and the distance to the next one, px. */
const FIRST_LINE = 37;
const LINE = 51;
/** Free space on the right, px. */
const RIGHT = 16;
/** Speeds of the slowest, the middle and the fastest wing, relative to that of the route. */
const PACES = [0.75, 1, 1.25];
/** The thin line is for a later start, h. */
const LATE = 0.75;

interface Hour {
  readonly bar: Bar;
  /** The forecast is incomplete along the route. */
  readonly isUnknown: boolean;
  /** Too much wind to land at the end. */
  readonly isWindy: boolean;
}
/** Weather along the route and wind at its end, for every hour of the day. */
function hoursAlong({ stretches }: Flight): readonly Hour[] {
  const { points } = S.route;
  const air = valueOf(airOf(points));
  const end = points.at(-1)!;
  const ground = valueOf(reliefOf(points))?.at(...end) ?? null;
  const midnight = dayOf(S.t) * 24;
  return HOURS.map(hour => {
    const at = (place: Pos) => air?.at(place, fullHour(midnight + hour)) ?? null;
    const airs = stretches.map(({ middle }) => at(middle));
    const last = at(end);
    const wind = last && ground !== null ? windOnLanding(last, ground) : null;
    return {
      bar: { ...NO_BAR, sky: Math.max(...airs.map(wetOf)) as Bar['sky'] },
      isUnknown: wind === null || airs.includes(null),
      isWindy: wind !== null && landingVerdict(limitsNow(), wind.speed) !== 'ok'
    };
  });
}
/** Behind the lines: hours with storms, hours with too much wind to land, and hours without a forecast. */
function behind(hours: readonly Hour[], { wide, at }: Hours): string {
  const columns = hours.map(({ bar, isUnknown, isWindy }, i) => {
    const left = at(HOURS[i]!) - wide / 2;
    const under = isUnknown ? dots(left, left + wide, HIGH - 3) : '';
    if (bar.sky !== 3 && !isWindy) return under;
    const verdict = bar.sky === 3 ? 'no' : 'care';
    return rect('warning', { x: left, width: wide + 0.4, height: HIGH }, { verdict }) + under;
  });
  const bars = hours.map(({ bar }) => bar);
  const windy = hours.findIndex(({ bar, isWindy }) => isWindy && bar.sky < 2);
  const flag = windy < 0 ? '' : shapes.flag(at(HOURS[windy]!) - 5, 24, { verdict: 'care' });
  return columns.join('') + weather(bars, at(FIRST_HOUR) - wide / 2, wide, 0, HIGH) + flag;
}

const clock = (t: number): string => format().clock(hourOf(t));
/** One wing: a line from its start to its landing, and a thin one for the later start. */
function lineOf(speed: number, y: number, w: number, { wide, at }: Hours): string {
  const { points } = S.route;
  const now = flight(points, S.t, speed);
  const late = flight(points, S.t + LATE, speed);
  if (!now || !late) return '';
  const { wind, units } = format();
  const start = at(hourOf(S.t));
  const arrive = (t: number): number => Math.min(w - RIGHT, start + (t - S.t) * wide);
  const lands = arrive(landsAt(now));
  const later = arrive(landsAt(late));
  const { verdict, soft } = now;
  const turns = now.times
    .slice(1, -1)
    .map(arrive)
    .filter(x => x < w - RIGHT)
    .map(x => circle('group-turn', x, y, 2.6));
  const lateLine =
    path('group-late halo', `M${f(start)} ${y}H${f(later)}`) +
    path('group-late', `M${f(start)} ${y}H${f(later - 5)}`, { verdict: late.verdict, soft: late.soft }) +
    circle('group-late-end', later, y, 4.6, { verdict: late.verdict });
  const line = `M${f(start)} ${y}H${f(lands)}`;
  return (
    group('', lateLine, {
      hold: `${wind(speed)} ${units.wind}, started 45 minutes later: lands at ${clock(landsAt(late))}`
    }) +
    path('group-line halo', line) +
    path('group-line', line, { verdict, soft }) +
    turns.join('') +
    placed({ x: lands, y: y - 3 }, wing(1.7, { verdict })) +
    words('number', Math.min(lands + 20, w - 50), y - 13, clock(landsAt(now)), { size: 'lg' }) +
    words('value', 21, y + 6, wind(speed), { size: 'lg', anchor: 'middle' })
  );
}
export function groupChart(flown: Flight, w: number): string {
  const hours = hoursAlong(flown);
  const draw = (on: Hours): string =>
    behind(hours, on) + PACES.map((pace, i) => lineOf(S.route.speed * pace, FIRST_LINE + i * LINE, w, on)).join('');
  return chart(w, HIGH, draw, { label: 'Each wing from start to landing' });
}
