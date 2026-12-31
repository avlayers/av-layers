/** The values of one hour at one place that are compared with limits. Values that the forecast does not have are null. */
import {
  isCeiling,
  isStormy,
  jump,
  read,
  rises,
  RULES,
  strongestWind,
  windAt,
  type Air,
  type Deck,
  type Fit,
  type Hour,
  type Wind
} from '@av/air';
import { minBy, octant } from '@av/air/math';
import { solarPosition } from '@av/solar';
import type { LatLon, Pos } from './geo.ts';

export interface Spot {
  readonly id: string;
  readonly name: string;
  /** Village or region. */
  readonly area: string;
  readonly lat: number;
  readonly lon: number;
  readonly at: Pos;
  /** m above the sea. */
  readonly alt: number;
  /** Suitability of the eight wind directions from north. Empty while the ground is not known (`isBare`). */
  readonly sectors: readonly Fit[];
  /** The directions are estimated from the terrain. */
  readonly guessed: boolean;
  /** Flat ground, such as a tow field: every wind direction is possible. */
  readonly flat: boolean;
  /** A wing over the place, m above the sea: the place is judged for a pilot in the air there. */
  readonly aloft?: number;
  /** The direction the slope faces, degrees; null on flat ground. */
  readonly faces: number | null;
  /** A listed launch, or any other place. */
  readonly kind: 'launch' | 'pin';
  /** Closed, or closed to paragliders; null if the source does not say. */
  readonly closed: boolean | null;
  /** The page of the launch at its source. */
  readonly page?: string;
}

/** The air over a place in one hour. */
export interface AirAt {
  readonly air: Air;
  /** Sun above the horizon, in civil twilight, or after it. */
  readonly light: Light;
}
export interface Facts extends AirAt {
  readonly hour: Hour;
  /** Wind at launch. */
  readonly wind: Wind | null;
  /** Gusts at the ground of the model. Null if they are weaker than the wind at launch, because they do not apply there. */
  readonly gust: number | null;
  /** The wind `RULES.aloft` above launch, and the strongest wind up to there, m/s. */
  readonly aloft: Wind | null;
  readonly above: number | null;
  /** How well the directions of the two winds suit the launch; null if its directions are not known. */
  readonly fit: Fit | null;
  readonly aloftFit: Fit | null;
  /** Mean climb rate, and the top of the lift. */
  readonly climb: number | null;
  readonly top: number | null;
  /** The lowest closed cloud layer. */
  readonly deck: Deck | null;
  readonly rain: number | null;
  readonly storm: Hour['storm'];
  readonly risks: Hour['risks'];
  /** Wind change within the height of a tow line; null at slopes. */
  readonly jump: number | null;
}

/** Civil twilight ends with the sun 6° below the horizon. */
export const TWILIGHT_DEG = -6;
/** Sun above the horizon, in civil twilight, or after it. */
export type Light = 'day' | 'dusk' | 'dark';
export function lightAt({ lat, lon }: LatLon, at: number): Light {
  const { elevationDeg, isDaylight } = solarPosition(lat, lon, at);
  if (isDaylight) return 'day';
  return Number.isFinite(elevationDeg) && elevationDeg > TWILIGHT_DEG ? 'dusk' : 'dark';
}
export const isDark = (place: LatLon, at: number): boolean => lightAt(place, at) === 'dark';
/** `ms` is the moment, if it is not the one of the hour. */
export const airOver = (hour: Hour, place: LatLon, ms = hour.at): AirAt => ({
  air: read(hour),
  light: lightAt(place, ms)
});
/** The lowest closed cloud layer. */
const closedDeck = ({ decks }: Air): Deck | null =>
  minBy(
    decks.filter(({ cover }) => isCeiling(cover)),
    ({ lo }) => lo
  );

/** Climbs that are strong enough, without a thunderstorm. */
export const isLifting = <F extends Pick<Facts, 'climb' | 'storm'>>(air: F): air is F & { readonly climb: number } =>
  rises(air.climb) && !isStormy(air.storm);

export const windOnGround = (hour: Hour, ground: number): Wind | null => windAt(hour, ground + RULES.overGround);

/** The part of a launch that the values depend on. */
type Stand = Pick<Spot, 'lat' | 'lon' | 'alt' | 'sectors' | 'flat'>;
/** Any place on or above the ground, without directions of a launch. */
export const standAt = ({ lat, lon }: LatLon, alt: number): Stand => ({ lat, lon, alt, sectors: [], flat: true });

export function facts(hour: Hour, spot: Stand): Facts {
  const { air, light } = airOver(hour, spot);
  const wind = windAt(hour, spot.alt + RULES.overLaunch);
  /* the ground of a coarse model can be above the launch */
  const ground = Math.max(spot.alt, hour.ground);
  const aloft = windAt(hour, ground + RULES.aloft);
  const fitOf = (blows: Wind | null): Fit | null => blows && (spot.sectors[octant(blows.from)] ?? null);
  return {
    hour,
    air,
    wind,
    gust: hour.gust !== null && wind && hour.gust < wind.speed ? null : hour.gust,
    aloft,
    above: strongestWind(hour, ground, ground + RULES.aloft),
    fit: fitOf(wind),
    aloftFit: fitOf(aloft),
    climb: hour.lift.climb,
    top: air.lift?.top ?? null,
    deck: closedDeck(air),
    rain: hour.rain,
    storm: hour.storm,
    risks: hour.risks,
    light,
    jump: spot.flat ? jump(hour, ground) : null
  };
}
