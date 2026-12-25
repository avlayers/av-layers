/** One day at a station beside its forecast. */
import { valueOf } from '@av/feed';
import { runsAt, windOver, type Blow, type Observation, type Spot, type Station } from '@av/pilot';
import { shapes } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { blankAt } from '@av/ui';
import { S } from '../core/state.ts';
import { dayOf, FIRST_HOUR, hourOf, HOURS, LAST_HOUR } from '../core/time.ts';
import { clockNow, dayLooks, feed, weekOf } from '../core/world.ts';
import { BAR, chart, EDGE, GUTTER, limitLine, rule, sign, type Hours } from '../paint/chart.ts';
import { INK, SOFT } from '../paint/text.ts';

/** A reading with its time as the app counts hours. */
export interface Timed extends Observation {
  readonly t: number;
}
export function seenOn(station: Station, day: number): readonly Timed[] {
  const clock = clockNow();
  const seen = valueOf(feed().observed(station)) ?? [];
  return seen.flatMap(one => {
    const t = one.at === null ? NaN : clock.t(one.at);
    return dayOf(t) === day ? [{ ...one, t }] : [];
  });
}
const isByDay = ({ t }: Timed): boolean => hourOf(t) >= FIRST_HOUR && hourOf(t) <= LAST_HOUR;

/** Stations measure this far above the ground, m. */
const MAST_M = 15;
/** The forecast at the station itself, so a difference is the model's own error there. */
function saidAt(station: Station, t: number): Blow | null {
  const hour = valueOf(weekOf(station))?.at(t);
  return hour ? windOver(hour, (station.z ?? hour.ground) + MAST_M) : null;
}
/** How a day ran against the forecast, m/s: positive when it blew harder. */
export const ranAt = (station: Station, seen: readonly Timed[]): number | null =>
  runsAt(seen.filter(isByDay).map(({ t, speed }) => ({ seen: speed, said: saidAt(station, t)?.speed ?? null })));

const HIGH = 150;
/** Room for the arrows under the wind, and for the wind itself, px. */
const ARROWS = 26;
const FOOT = 30;
const HEAD = 12;
const ARROW = 0.74;
/** A reading belongs to the arrow of an hour this close to it, h. */
const AT_HOUR = 0.2;
interface Said {
  readonly hour: number;
  readonly wind: Blow;
  /** The same as the mean where nobody forecasts gusts. */
  readonly gust: number;
}
type Known = Timed & { readonly speed: number };
const isKnown = (one: Timed): one is Known => one.speed !== null;

/** From the mean wind of the forecast up to its gusts. */
function bandArt(said: readonly Said[], w: number, { at }: Hours, y: (speed: number) => number): string {
  if (!said.length) return blankAt('live-said', GUTTER, 4, w - GUTTER - EDGE, HIGH - 34);
  const gusts = said.map(({ hour, gust }) => `${f(at(hour))} ${f(y(gust))}`);
  const means = said.map(({ hour, wind }) => `${f(at(hour))} ${f(y(wind.speed))}`);
  return `<path d="M${[...gusts, ...means.reverse()].join('L')}Z" fill="${BAR}" fill-opacity=".5"/>`;
}
/** A dot for the mean, with a line up to the gust. */
function dotsArt(seen: readonly Known[], { at }: Hours, y: (speed: number) => number): string {
  const lines = seen.map(({ t, speed, gust }) => `M${f(at(hourOf(t)))} ${f(y(speed))}V${f(y(gust ?? speed))}`);
  const dots = seen.map(({ t, speed }) => `<circle cx="${f(at(hourOf(t)))}" cy="${f(y(speed))}" r="2.700"/>`);
  return `<path d="${lines.join('')}" stroke="${INK}" stroke-width="1.700" stroke-linecap="round" stroke-opacity=".7"/><g fill="${INK}">${dots.join('')}</g>`;
}
/** Pale: where the wind should have come from. Dark: where it came from. */
function arrowsArt(said: readonly Said[], seen: readonly Known[], { at }: Hours): string {
  const arrow = (hour: number, blow: Blow, ink: string): string => shapes.arrow(at(hour), HIGH - 13, blow, ink, ARROW);
  return HOURS.map(hour => {
    const forecast = said.find(one => one.hour === hour);
    const reading = seen.find(({ t, from }) => from !== null && Math.abs(hourOf(t) - hour) < AT_HOUR);
    return (
      (forecast ? `<g opacity=".45">${arrow(hour, forecast.wind, SOFT)}</g>` : '') +
      (reading ? arrow(hour, { speed: reading.speed, from: reading.from! }, INK) : '')
    );
  }).join('');
}
export function debriefChart(spot: Spot, w: number, day: number, all: readonly Timed[]): string {
  const limit = S.limits.gust;
  const seen = all.filter(isKnown);
  const said = dayLooks(spot, day).flatMap(({ facts }, i): readonly Said[] => {
    if (!facts?.wind) return [];
    return [{ hour: HOURS[i]!, wind: facts.wind, gust: facts.gust ?? facts.wind.speed }];
  });
  const peaks = [...said, ...seen.map(({ speed, gust }) => ({ gust: gust ?? speed }))].map(({ gust }) => gust);
  const most = Math.max(limit * 1.35, ...peaks) * 1.06;
  const y = (speed: number): number => HIGH - FOOT - clamp(speed / most) * (HIGH - FOOT - HEAD);
  /* every other reading is enough to see how it went */
  const dots = seen.filter(isByDay).filter((_, i) => i % 2 === 0);
  const name = 'Band: forecast wind up to gusts. Dots: measured, with a line up to the gust. Dotted: your limit';
  return chart(
    w,
    HIGH,
    'Measured wind against the forecast',
    hours =>
      sign('sock', 0, HIGH - ARROWS, name) +
      bandArt(said, w, hours, y) +
      limitLine(y(limit), w) +
      dotsArt(dots, hours, y) +
      rule(HIGH - ARROWS, w) +
      arrowsArt(said, seen, hours)
  );
}
