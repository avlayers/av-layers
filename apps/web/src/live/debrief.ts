/** The measured wind of a day at a station, compared with its forecast. */
import { valueOf } from '@av/feed';
import { medianDifference, windOver, type Observation, type Station } from '@av/pilot';
import { shapes, type Wind } from '@av/sky';
import { f } from '@av/sky/math';
import { circle, group, path } from '@av/sky/svg';
import { blankAt } from '@av/ui';
import { clockNow } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { hourAt } from '../core/forecast.ts';
import { limitsNow } from '../core/limits.ts';
import { dayHours, dayOf, firstHour, hourOf, lastHour } from '../core/time.ts';
import { chart, limitLine, rowIcon, windScale, type Hours } from '../paint/chart.ts';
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
interface ForecastWind {
  readonly t: number;
  readonly wind: Wind;
  /** The same as the mean without a forecast of gusts. */
  readonly gust: number;
}
/** The forecast at the station, so a difference is the error of the model there. */
function forecastAt(station: Station, t: number): ForecastWind | null {
  const hour = hourAt(station, t);
  const wind = hour ? windOver(hour, (station.z ?? hour.ground) + MAST_M) : null;
  return wind && { t, wind, gust: Math.max(hour!.gust ?? 0, wind.speed) };
}
/** Median difference between measured and forecast wind, m/s. Positive: stronger than forecast. */
export const usualDifference = (station: Station, seen: readonly TimedReading[]): number | null =>
  medianDifference(
    seen.filter(isByDay).map(({ t, speed }) => ({
      measured: speed,
      forecast: forecastAt(station, t)?.wind.speed ?? null
    }))
  );

const HIGH = 150;
/** Height of the row of arrows, and free space below and above the wind, px. */
const ARROWS = 26;
const FOOT = 30;
const HEAD = 12;
const ARROW = 0.74;
/** A reading this close to a full hour gives the arrow of that hour, h. */
const AT_HOUR = 0.2;
type KnownReading = TimedReading & { readonly speed: number };
const isKnown = (one: TimedReading): one is KnownReading => one.speed !== null;
const peakOf = ({ speed, gust }: KnownReading): number => gust ?? speed;

/** The forecast, from the mean wind up to the gusts. */
function bandArt(said: readonly ForecastWind[], w: number, { at }: Hours, y: (speed: number) => number): string {
  if (!said.length) return blankAt('live-said', { x: GUTTER, y: 4, width: w - GUTTER - EDGE, height: HIGH - 34 });
  const gusts = said.map(({ t, gust }) => `${f(at(hourOf(t)))} ${f(y(gust))}`);
  const means = said.map(({ t, wind }) => `${f(at(hourOf(t)))} ${f(y(wind.speed))}`);
  return path('forecast-range', `M${[...gusts, ...means.reverse()].join('L')}Z`);
}
/** Radius of a dot, and least distance between two, px. */
const DOT = { r: 2.7, apart: 6 };
/** The readings: a dot for the mean, with a line up to the gust. Where they are too close, the strongest one is drawn. */
function dotsArt(seen: readonly KnownReading[], { at }: Hours, y: (speed: number) => number): string {
  const drawn = new Map<number, KnownReading>();
  for (const one of seen) {
    const place = Math.floor(at(hourOf(one.t)) / DOT.apart);
    const other = drawn.get(place);
    if (!other || peakOf(one) > peakOf(other)) drawn.set(place, one);
  }
  const all = [...drawn.values()].map(one => ({ ...one, x: at(hourOf(one.t)) }));
  const lines = all.map(one => `M${f(one.x)} ${f(y(one.speed))}V${f(y(peakOf(one)))}`);
  return (
    path('reading-gusts', lines.join('')) +
    all.map(({ x, speed }) => circle('reading-dot', x, y(speed), DOT.r)).join('')
  );
}
/** Wind directions, forecast ones paler. */
function arrowsArt(said: readonly ForecastWind[], seen: readonly KnownReading[], { at }: Hours): string {
  const arrow = (hour: number, blow: Wind): string => shapes.arrow(at(hour), HIGH - 13, blow, ARROW);
  const forecast = said.map(({ t, wind }) => arrow(hourOf(t), wind));
  const measured = dayHours().map(hour => {
    const reading = seen.find(({ t, from }) => from !== null && Math.abs(hourOf(t) - hour) < AT_HOUR);
    return reading ? arrow(hour, { speed: reading.speed, from: reading.from! }) : '';
  });
  return group('forecast-winds', forecast.join('')) + measured.join('');
}
/** The readings of a day against the forecast at the station. */
export function debriefChart(station: Station, w: number, day: number, all: readonly TimedReading[]): string {
  const limit = limitsNow().gust;
  const seen = all.filter(isKnown);
  const said = dayHours().flatMap(hour => forecastAt(station, day * 24 + hour) ?? []);
  const max = windScale(limit, [...said.map(({ gust }) => gust), ...seen.map(peakOf)]);
  const y = (speed: number): number => HIGH - FOOT - (speed / max) * (HIGH - FOOT - HEAD);
  const label = 'Measured wind and forecast';
  const legend = 'Band: forecast, from wind to gusts. Dots: measured, with a line up to the gust. Dotted: your limit';
  const draw = (hours: Hours): string =>
    rowIcon('sock', 0, HIGH - ARROWS, legend) +
    bandArt(said, w, hours, y) +
    limitLine(y(limit), w) +
    dotsArt(seen.filter(isByDay), hours, y) +
    path('row-line', `M${GUTTER} ${HIGH - ARROWS}H${w - EDGE}`) +
    arrowsArt(said, seen, hours);
  return chart(w, HIGH, draw, { label });
}
