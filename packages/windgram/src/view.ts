// The forecast of a point as the charts of @av/charts read it: its place, the hours of the loaded frames, and the pilot's units.

import { NO_DATA, read, readDay, valleyOf, type Air, type Day, type Fit, type Hour, type Place, type Strain } from '@av/air';
import { perObject } from '@av/air/cache';
import { polar } from '@av/air/math';
import { noHour, placeFor, type View } from '@av/charts';
import { baseUnitSystem, launchGustKmh, resolvedClimbUnit, resolvedWindUnit, unitsKey, type DisplayUnits, type GeoPoint, type PinnedBuild, type PointFrame } from '@av/client';
import type { Site } from '@av/client/sites';
import { GUST_CROSS_KMH, GUST_OFF_KMH, sectorLevel, STRONG_MPS } from '@av/client/launch-fit';
import { chartIcons } from '@av/tokens/icons';
import { clockAt, dayName, hourOfDay, lightHours, ready, type Airspace } from '@av/feed';
import { hourFrom, momentIn } from '@av/feed/hour';
import { DEFAULT_LIMITS, facts, formatter, IMPERIAL, isTowField, METRIC, spotOn, strainAloft, xy, type Facts, type Format, type Relief, type Spot, type Verdict } from '@av/pilot';
import { limitHeightM, type ChartAirspace, type ChartLimit } from './airspace-limit.ts';
import type { PublishedForecastHour } from './internal-meteo.ts';

/** The launch at a point: its wind directions and its height, as far as they are known. */
export type ChartLaunch = Pick<Site, 'name' | 'altitude' | 'wind' | 'windEstimated'>;

interface ViewInput {
  readonly loaded: ReadonlyMap<string, PointFrame>;
  /** A frame without a value has not arrived yet. */
  isSettled(frame: PointFrame): boolean;
  readonly loading: boolean;
  readonly hours: readonly PublishedForecastHour[];
  readonly units: DisplayUnits;
  readonly launch: ChartLaunch | null;
  readonly airspace: readonly ChartAirspace[];
  readonly relief: Relief | null;
  /** Heights count from the launch, as they always do at a tow field. */
  readonly above: boolean;
  readonly bestDay: string | null;
  /** The first and the last of the days shown side by side, `YYYY-MM-DD`. */
  readonly shown: readonly [first: string, last: string];
}

/** What a mounted chart reads (charts.tsx). `t` is in hours since midnight today at the point. */
export interface ChartView extends View {
  launchWind: NonNullable<View['launchWind']>;
  /** The hour whose values are drawn at `t`. */
  snap(t: number): number;
  /** The hours that go with `t`: those of its day, or only that hour where the charts do not draw it. */
  dayWith(t: number): Day;
  /** The airspace over the point failed to load: unknown, not clear. */
  readonly isAirspaceUnknown?: boolean;
}
export interface PointView extends ChartView {
  /** A frame belongs to one hour. */
  timeOf(validAt: string): number;
  frameAt(t: number): string | null;
  dayNumber(dateKey: string): number;
  dateKey(day: number): string;
}

/** The sign of an hour or a day without a forecast. */
export const LACK = { art: chartIcons.help, name: NO_DATA } as const;
const formats = new Map<string, { readonly format: Format; readonly strain: Strain }>();
/** The pilot's units as the charts read them, and the limits for wind aloft in them. */
export function formatFor(units: DisplayUnits) {
  const key = unitsKey(units);
  let made = formats.get(key);
  if (!made) {
    const base = baseUnitSystem(units) === 'imperial' ? IMPERIAL : METRIC;
    const format = formatter({ ...base, wind: resolvedWindUnit(units), climb: resolvedClimbUnit(units) });
    formats.set(key, made = { format, strain: strainAloft({ ...DEFAULT_LIMITS, step: format.step }) });
  }
  return made;
}

/** The dial's limits for wind and gusts on the ground (`@av/client/launch-fit`). */
export function launchVerdict(speedMps: number, gustMps: number | null): Verdict {
  const gust = gustMps === null ? 0 : launchGustKmh(gustMps);
  if (speedMps >= STRONG_MPS || gust >= GUST_OFF_KMH) return 'no';
  return gust >= GUST_CROSS_KMH ? 'care' : 'ok';
}

const OCTANTS = [0, 1, 2, 3, 4, 5, 6, 7] as const;
/** A launch with its directions and its hill; any other point is level ground without a direction. */
function spotFor(point: GeoPoint, launch: ChartLaunch | null, groundM: number, relief: Relief | null): Spot {
  const { lat, lon } = point, alt = launch?.altitude ?? groundM, name = launch?.name ?? 'Point';
  const listed = launch && spotOn(relief, {
    id: name, name, area: '', lat, lon, kind: 'launch', alt, closed: null,
    ...(launch.wind ? { sectors: OCTANTS.map(i => sectorLevel(launch.wind!, i) as Fit), guessed: launch.windEstimated ?? false } : {}),
  });
  return listed ?? { id: name, name, area: '', lat, lon, at: xy(lat, lon), alt, sectors: [], guessed: false, flat: true, faces: null, kind: 'pin', closed: null };
}

/**
 * Airspace with limits that hold for every hour drawn: a flight level is at its lowest height as a floor and at its highest as a ceiling,
 * so that a zone is never smaller than published and the days are painted once.
 */
function zonesFor(airspace: readonly ChartAirspace[], hours: readonly PublishedForecastHour[]): readonly Airspace[] {
  const bound = (limit: ChartLimit | null, open: number, pick: (...heights: number[]) => number) => {
    if (!limit) return { metres: open, overGround: open === 0 };
    if (limit.fl === undefined) return { metres: limit.m, overGround: limit.agl ?? false };
    return { metres: hours.length ? pick(...hours.map(hour => limitHeightM(limit, hour))) : limit.m, overGround: false, level: limit.fl };
  };
  return airspace.filter(zone => !zone.unknown).map(({ tag, name = tag, kind, cls, floor, ceiling }, i) => ({
    id: String(i), name, kind, cls, rings: [], hours: ready(''),
    floor: bound(floor, 0, Math.min), ceiling: bound(ceiling, Infinity, Math.max),
  }));
}

/** Returns the view of each input. What did not change keeps its identity, so the charts paint a day once. */
export function createPointView(build: PinnedBuild, point: GeoPoint, timeZone: string, now = Date.now()) {
  const clock = clockAt(timeZone, now);
  const [first, last] = lightHours(point, clock);
  const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const timeOf = (validAt: string) => Math.ceil(clock.t(Date.parse(validAt)) - 0.5);
  const validTimes = new Map(build.manifest.frames.map(frame => [frame.id, frame.validTime]));
  const frameAt = (t: number) => momentIn(build, clock.ms(t))?.now.id ?? null;
  const times = build.manifest.frames.map(frame => Math.floor(timeOf(frame.validTime) / 24));
  const [firstDay, lastDay] = [times[0] ?? 0, times.at(-1) ?? 0];
  const days = Array.from({ length: lastDay - firstDay + 1 }, (_, i) => firstDay + i);

  const made = new Map<number, { readonly now: PointFrame; readonly next: PointFrame; readonly hour: Hour | null }>();
  const painted = new Map<number, { readonly hours: readonly (Hour | null | undefined)[]; readonly day: Day }>();
  let place: { readonly key: string; readonly relief: Relief | null; readonly spot: Spot; readonly place: Place; factsOf(hour: Hour): Facts } | null = null;

  return ({ loaded, isSettled, loading, hours: forecast, units, launch, airspace, relief, above, bestDay, shown }: ViewInput): PointView => {
    const { format, strain } = formatFor(units);
    const hourAt = (t: number): Hour | null | undefined => {
      const ms = clock.ms(t), when = momentIn(build, ms);
      if (!when) return null;
      const now = loaded.get(when.now.id), next = loaded.get(when.next.id);
      if (!now || !next || !isSettled(now) || !isSettled(next)) {
        if (loading) return undefined;
        if (!now || !next) return null;
      }
      const kept = made.get(t);
      if (kept?.now === now && kept.next === next) return kept.hour;
      const hour = hourFrom({ now, next }, build, { at: ms, hour: hourOfDay(clock, ms), validAt: when.now.at, rough: when.next.shown ? null : 'outlook' });
      made.set(t, { now, next, hour });
      return hour;
    };

    const model = forecast.find(hour => hour.modelTerrainM !== null)?.modelTerrainM ?? null;
    const ground = forecast.find(hour => hour.fineTerrainM != null)?.fineTerrainM ?? model ?? 0;
    const key = [launch?.name, launch?.altitude, launch?.wind, launch?.windEstimated, model, ground].join('|');
    if (place?.key !== key || place.relief !== relief) {
      const spot = spotFor(point, launch, ground, relief);
      place = { key, relief, spot, place: placeFor(spot, relief, spot.flat ? spot.alt : model ?? spot.alt), factsOf: perObject((hour: Hour) => facts(hour, spot)) };
    }
    const { spot, place: ofPlace, factsOf } = place;
    const lowest = Math.round(valleyOf(ofPlace));
    const hourOr = (t: number): Hour => hourAt(t) ?? noHour(clock.ms(t), hourOfDay(clock, clock.ms(t)), lowest);
    const airOn = (day: number): Day => {
      const known = hours.map(hour => hourAt(day * 24 + hour)), kept = painted.get(day);
      if (kept && known.every((hour, i) => hour === kept.hours[i])) return kept.day;
      const next = readDay(hours.map((hour, i) => known[i] ?? hourOr(day * 24 + hour)));
      painted.set(day, { hours: known, day: next });
      return next;
    };
    const drawn = forecast.filter(({ validAt }) => {
      const t = timeOf(validAt), date = clock.date(Math.floor(t / 24));
      return date >= shown[0] && date <= shown[1] && hours.includes(((t % 24) + 24) % 24);
    });
    return {
      spot, place: ofPlace, hours, days, format, strain, hourAt, airOn, timeOf,
      from: above || isTowField(spot) ? spot.alt : null,
      atLaunch: launchVerdict,
      zones: zonesFor(airspace, drawn),
      isAirspaceUnknown: airspace.some(zone => zone.unknown),
      launchWind(t) {
        const hour = hourAt(t);
        const wind = hour && hour.u !== null && hour.v !== null ? polar(hour.u, hour.v) : null;
        return { wind, gust: hour?.gust ?? null };
      },
      airAt: (t): Air => read(hourOr(t)),
      factsAt(t) {
        const hour = hourAt(t);
        return hour ? factsOf(hour) : null;
      },
      dayText(day) {
        const date = clock.date(day), { short, number } = dayName(date);
        return `${date === bestDay ? '★ ' : ''}${short} ${number}`;
      },
      lack: LACK,
      frameAt,
      snap(t) {
        const id = frameAt(t);
        return id === null ? t : timeOf(validTimes.get(id)!);
      },
      dayNumber: date => clock.day(date),
      dateKey: day => clock.date(day),
      dayWith: t => hours.includes(hourOfDay(clock, clock.ms(t))) ? airOn(Math.floor(t / 24)) : readDay([hourOr(t)]),
    };
  };
}
