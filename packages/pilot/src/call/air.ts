/** What counts for anybody in the air, whatever they took off from: at the start of a glide and on every stretch of a route. */
import { read, type Air, type Hour } from '@av/sky';
import { isClosed, type AirZone } from '../airspace.ts';
import { isDark, windOver, type Blow } from '../facts.ts';
import type { LatLon } from '../geo.ts';
import { kmh, type Limits } from '../limits.ts';
import { cloudCheck } from './cloud.ts';
import { care, FINE, no, settle, unchecked, unknown, type Judgement, type Settled } from './judge.ts';
import { climbCheck, rainCheck, stormCheck } from './weather.ts';
import { aloftCheck, gustCheck } from './wind.ts';

/** Airspace one flies into: closed, only with a permission, none, or nobody knows. */
export function zoneCheck(zone: Pick<AirZone, 'kind'> | null | undefined): Judgement {
  if (zone === undefined) return unchecked('air-unchecked');
  if (zone === null) return FINE;
  return isClosed(zone) ? no('airspace') : care('airspace');
}

/** The air over a place in one hour. */
export interface AirAt {
  readonly air: Air;
  readonly dark: boolean;
}
export const airOver = (hour: Hour, place: LatLon): AirAt => ({ air: read(hour), dark: isDark(place, hour.at) });

/** Who flies already stands a little more than who launches: this much over the own limits for wind and for gusts, m/s. */
const OVER = { wind: kmh(8), gust: kmh(4) };
function flyingWindCheck(wind: Blow | null, limits: Limits): Judgement {
  if (!wind) return unknown('missing');
  if (wind.speed > limits.gust + OVER.gust) return no('wind-far');
  return wind.speed > limits.wind + OVER.wind ? care('wind') : FINE;
}
/** `z` is the height that has to be free of cloud, m above the sea, `wind` the one at the height they fly at. */
export function airChecks({ air, dark }: AirAt, z: number, wind: Blow | null, limits: Limits): readonly Judgement[] {
  const { hour } = air;
  return [
    dark ? no('dark') : FINE,
    stormCheck(hour),
    rainCheck(hour),
    cloudCheck(air, z, 0),
    gustCheck({ gust: hour.gust, wind: null }, limits),
    flyingWindCheck(wind, limits),
    aloftCheck({ above: wind && wind.speed, aloft: wind, risks: hour.risks }),
    climbCheck(hour.lift.climb, limits)
  ];
}
/** The call for somebody at a height above the sea with no launch under them. */
export const airCall = (at: AirAt, z: number, limits: Limits): Settled =>
  settle(airChecks(at, z, windOver(at.air.hour, z), limits), at.air.hour.rough);
