/** The measured wind of a day at a station, compared with its forecast. */
import { valueOf } from '@av/feed';
import { medianDifference, windOver, type Observation, type Spot, type Station } from '@av/pilot';
import { shapes, type Wind } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { circle, group, path } from '@av/sky/svg';
import { blankAt } from '@av/ui';
import { assessDay } from '../core/assessment.ts';
import { clockNow } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { hourAt } from '../core/forecast.ts';
import { limitsNow } from '../core/limits.ts';
import { dayHours, dayOf, firstHour, hourOf, lastHour } from '../core/time.ts';
import { chart, limitLine, rowIcon, type Hours } from '../paint/chart.ts';
import { EDGE, GUTTER } from '../paint/sheet.ts';

/** A reading with its time in hours of the app's clock. */
export interface TimedReading extends Observation {
  readonly t: number;
}
export function readingsOn(station: Station, day: number): readonly TimedReading[] {
  const clock = clockNow();
  const readings = valueOf(feed().observed(station)) ?? [];
  return readings.flatMap(one => {
    const t = one.at === null ? NaN : clock.t(one.at);
    return dayOf(t) === day ? [{ ...one, t }] : [];
  });
}
const isByDay = ({ t }: TimedReading): boolean => hourOf(t) >= firstHour() && hourOf(t) <= lastHour();

/** Height of a station's mast, m. */
const MAST_M = 15;
/** The forecast at the station, so a difference is the error of the model there. */
function forecastAt(station: Station, t: number): Wind | null {
  const hour = hourAt(station, t);
  return hour ? windOver(hour, (station.z ?? hour.ground) + MAST_M) : null;
}
/** Median difference between measured and forecast wind, m/s. Positive: stronger than forecast. */
export const usualDifference = (station: Station, seen: readonly TimedReading[]): number | null =>
  medianDifference(
    seen.filter(isByDay).map(({ t, speed }) => ({ measured: speed, forecast: forecastAt(station, t)?.speed ?? null }))
  );

const HIGH = 150;
/** Height of the row of arrows, and free space below and above the wind, px. */
const ARROWS = 26;
const FOOT = 30;
const HEAD = 12;
const ARROW = 0.74;
/** A reading this close to a full hour gives the arrow of that hour, h. */
const AT_HOUR = 0.2;
interface ForecastWind {
  readonly hour: number;
  readonly wind: Wind;
  /** The same as the mean without a forecast of gusts. */
  readonly gust: number;
}
type KnownReading = TimedReading & { readonly speed: number };
const isKnown = (one: TimedReading): one is KnownReading => one.speed !== null;

/** The forecast, from the mean wind up to the gusts. */
function bandArt(said: readonly ForecastWind[], w: number, { at }: Hours, y: (speed: number) => number): string {
  if (!said.length) return blankAt('live-said', { x: GUTTER, y: 4, width: w - GUTTER - EDGE, height: HIGH - 34 });
  const gusts = said.map(({ hour, gust }) => `${f(at(hour))} ${f(y(gust))}`);
  const means = said.map(({ hour, wind }) => `${f(at(hour))} ${f(y(wind.speed))}`);
  return path('forecast-range', `M${[...gusts, ...means.reverse()].join('L')}Z`);
}
/** The readings: a dot for the mean, with a line up to the gust. */
function dotsArt(seen: readonly KnownReading[], { at }: Hours, y: (speed: number) => number): string {
  const lines = seen.map(({ t, speed, gust }) => `M${f(at(hourOf(t)))} ${f(y(speed))}V${f(y(gust ?? speed))}`);
  const dots = seen.map(({ t, speed }) => circle('reading-dot', at(hourOf(t)), y(speed), 2.7));
  return path('reading-gusts', lines.join('')) + dots.join('');
}
/** Wind directions, forecast ones paler. */
function arrowsArt(said: readonly ForecastWind[], seen: readonly KnownReading[], { at }: Hours): string {
  const arrow = (hour: number, blow: Wind): string => shapes.arrow(at(hour), HIGH - 13, blow, ARROW);
  const forecast = said.map(({ hour, wind }) => arrow(hour, wind));
  const measured = dayHours().map(hour => {
    const reading = seen.find(({ t, from }) => from !== null && Math.abs(hourOf(t) - hour) < AT_HOUR);
    return reading ? arrow(hour, { speed: reading.speed, from: reading.from! }) : '';
  });
  return group('forecast-winds', forecast.join('')) + measured.join('');
}
export function debriefChart(spot: Spot, w: number, day: number, all: readonly TimedReading[]): string {
  const limit = limitsNow().gust;
  const seen = all.filter(isKnown);
  const said = assessDay(spot, day).flatMap(({ facts }, i): readonly ForecastWind[] => {
    if (!facts?.wind) return [];
    return [{ hour: dayHours()[i]!, wind: facts.wind, gust: facts.gust ?? facts.wind.speed }];
  });
  const peaks = [...said, ...seen.map(({ speed, gust }) => ({ gust: gust ?? speed }))].map(({ gust }) => gust);
  const max = Math.max(limit * 1.35, ...peaks) * 1.06;
  const y = (speed: number): number => HIGH - FOOT - clamp(speed / max) * (HIGH - FOOT - HEAD);
  const dots = seen.filter(isByDay).filter((_, i) => i % 2 === 0);
  const label = 'Measured wind and forecast';
  const legend = 'Band: forecast, from wind to gusts. Dots: measured, with a line up to the gust. Dotted: your limit';
  const draw = (hours: Hours): string =>
    rowIcon('sock', 0, HIGH - ARROWS, legend) +
    bandArt(said, w, hours, y) +
    limitLine(y(limit), w) +
    dotsArt(dots, hours, y) +
    path('row-line', `M${GUTTER} ${HIGH - ARROWS}H${w - EDGE}`) +
    arrowsArt(said, seen, hours);
  return chart(w, HIGH, draw, { label });
}
