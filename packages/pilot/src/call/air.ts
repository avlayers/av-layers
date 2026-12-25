/** The checks for a pilot in the air, for the start of a glide and for every stretch of a route. */
import { read, type Air, type Hour } from '@av/sky';
import { isClosed, type AirZone } from '../airspace.ts';
import { isDark, windOver, type Wind } from '../facts.ts';
import type { LatLon } from '../geo.ts';
import { kmh, type Limits } from '../limits.ts';
import { cloudCheck } from './cloud.ts';
import { care, FINE, no, settle, unchecked, unknown, type Judgement, type Settled } from './judge.ts';
import { climbCheck, rainCheck, stormCheck } from './weather.ts';
import { aloftCheck, gustCheck } from './wind.ts';

/** Airspace on the way: closed, with permission only, none, or not known. */
export function zoneCheck(zone: Pick<AirZone, 'kind'> | null | undefined): Judgement {
  if (zone === undefined) return unchecked('air-unchecked');
  if (zone === null) return FINE;
  return isClosed(zone) ? no('airspace') : care('airspace');
}

/** The air over a place in one hour, and the daylight. */
export interface AirAt {
  readonly air: Air;
  readonly dark: boolean;
}
/** `ms` is the moment, if it is not the one of the hour. */
export const airOver = (hour: Hour, place: LatLon, ms = hour.at): AirAt => ({
  air: read(hour),
  dark: isDark(place, ms)
});

/** Added to the limits for wind and gusts at launch, because stronger wind is acceptable in the air, m/s. */
const OVER = { wind: kmh(8), gust: kmh(4) };
function flyingWindCheck(wind: Wind | null, limits: Limits): Judgement {
  if (!wind) return unknown('missing');
  if (wind.speed > limits.gust + OVER.gust) return no('wind-far');
  return wind.speed > limits.wind + OVER.wind ? care('wind') : FINE;
}
/** `z` is the height that has to be free of cloud, m above the sea. `wind` is the wind at flying height. */
export function airChecks({ air, dark }: AirAt, z: number, wind: Wind | null, limits: Limits): readonly Judgement[] {
  const { hour } = air;
  return [
    dark ? no('dark') : FINE,
    stormCheck(hour),
    rainCheck(hour),
    cloudCheck(air, z, 0),
    gustCheck({ gust: hour.gust, wind: null, risks: hour.risks }, limits),
    flyingWindCheck(wind, limits),
    aloftCheck({ above: wind && wind.speed, aloft: wind, risks: hour.risks }),
    climbCheck(hour.lift.climb, limits)
  ];
}
/** The call at a height above the sea, without a launch. */
export const airCall = (at: AirAt, z: number, limits: Limits): Settled =>
  settle(airChecks(at, z, windOver(at.air.hour, z), limits), at.air.hour.rough);
