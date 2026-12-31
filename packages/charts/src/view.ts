/** What the charts of a place are drawn from. The app builds it, and keeps `place`, `strain` and the days while they are the same. */
import type { Airspace } from '@av/feed';
import type { Facts, Format, Spot, Verdict } from '@av/pilot';
import type { Air, Day, Hour, Place, Strain, Wind } from '@av/air';
import { roughHeight } from './rough.ts';

/** Heights and speeds as the pilot reads them. */
export interface Reader {
  readonly format: Format;
  /** The height that the numbers count from, m above the sea; null for the sea. */
  readonly from: number | null;
  /** What the heights count from, beside their unit: `MSL`. */
  readonly datum?: string;
  /** Wind in the air against the limits. */
  readonly strain: Strain;
  /** Wind at launch against the limits, m/s. Unknown gusts are null. */
  atLaunch(speed: number, gust: number | null): Verdict;
}
/** The forecast of a place. `t` is in hours since midnight today there. */
export interface Forecast {
  readonly spot: Spot;
  /** Null if no forecast has the hour, undefined while it is loading. */
  hourAt(t: number): Hour | null | undefined;
  /** The wind at launch, if it is not that of the air at its height. */
  launchWind?(t: number): LaunchWind;
}
export interface LaunchWind {
  readonly wind: Wind | null;
  readonly gust: number | null;
}
export interface View extends Reader, Forecast {
  readonly place: Place;
  /** The airspace over the place. */
  readonly zones: readonly Airspace[];
  /** The hours of every day, and the days, in ascending order without gaps. */
  readonly hours: readonly number[];
  readonly days: readonly number[];
  /** An hour without a forecast has only missing values. */
  airAt(t: number): Air;
  airOn(day: number): Day;
  factsAt(t: number): Facts | null;
  /** `Thu 13` */
  dayText(day: number): string;
  /** What to put beside the name of a day where there is room, alone where only it fits: `4→2★`, its stars since the previous run. */
  dayMark?(day: number): string | undefined;
  /** Why a day that has loaded is empty. */
  readonly lack: { readonly art: string; readonly name: string };
}

/** A height as the scale of its picture has it. One of the forecast is in coarse steps where its `hour` is several days ahead. */
export const heightText = (
  { format, from }: Pick<Reader, 'format' | 'from'>,
  z: number,
  hour?: Pick<Hour, 'rough'>
): string => (hour?.rough === 'outlook' ? roughHeight(format, z, from) : format.heightFrom(z, from));
