/** The place, the forecast and the settings of the pilot for the charts (@av/charts). */
import { lackOf, valueOf } from '@av/feed';
import type { Spot } from '@av/pilot';
import type { Forecast, Reader, View } from '@av/charts';
import {
  assess,
  dayHours,
  dayText,
  firstBarDay,
  format,
  hourAt,
  isAbove,
  NOTHING_THERE,
  strainNow,
  verdictAtLaunch,
  weekDays,
  weekOf,
  whyMissing,
  zonesOver
} from '@av/state';
import { airOf, airOfDay, placeOf } from './place.ts';

/** Without a spot, heights count from the sea. */
export const readerOf = (spot: Spot | null): Reader => ({
  format: format(),
  from: spot && isAbove(spot) ? spot.alt : null,
  strain: strainNow(),
  atLaunch: verdictAtLaunch
});
export const forecastOf = (spot: Spot): Forecast => ({ spot, hourAt: t => hourAt(spot, t) });
export const viewOf = (spot: Spot): View => ({
  ...readerOf(spot),
  ...forecastOf(spot),
  place: placeOf(spot),
  zones: valueOf(zonesOver(spot.at)) ?? [],
  hours: dayHours(),
  days: weekDays(firstBarDay()),
  airAt: t => airOf(spot, t),
  airOn: day => airOfDay(spot, day),
  factsAt: t => assess(spot, t).facts,
  dayText,
  lack: whyMissing(lackOf(weekOf(spot))) ?? NOTHING_THERE
});
