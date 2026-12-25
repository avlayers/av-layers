/** The values of one hour at one place that are compared with limits. Values that the forecast does not have are null. */
import { isStormy, jump, read, rises, RULES, strongestWind, windAt, type Air, type Deck, type Hour } from '@av/sky';
import { minBy } from '@av/sky/math';
import { solarPosition } from '@av/solar';
import { octant, type LatLon, type Pos } from './geo.ts';
import { kmh } from './limits.ts';

/** How well a wind direction suits a launch: 2 good, 1 possible, 0 no. */
export type Fit = 0 | 1 | 2;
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
  /** The direction the slope faces, degrees; null on flat ground. */
  readonly faces: number | null;
  /** A listed launch, or any other place. */
  readonly kind: 'launch' | 'pin';
  /** Closed, or closed to paragliders; null if the source does not say. */
  readonly closed: boolean | null;
  /** The page of the launch at its source. */
  readonly page?: string;
}

/** Speed in m/s, and the direction the wind comes from in degrees. */
export interface Wind {
  readonly speed: number;
  readonly from: number;
}

/** The air over a place in one hour. */
export interface AirAt {
  readonly air: Air;
  /** After the end of civil twilight. */
  readonly dark: boolean;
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
  readonly fit: Fit | null;
  /** The wind above comes from behind the launch and is strong enough for a rotor. */
  readonly lee: boolean | null;
  /** Mean climb rate, and the top of the lift. */
  readonly climb: number | null;
  readonly top: number | null;
  /** The lowest closed cloud layer, and the lowest cloud: that layer or the cumulus base, m above the sea. */
  readonly deck: Deck | null;
  readonly ceiling: number | null;
  /** False if the forecast has cloud without a base, or no cloud cover. */
  readonly isCeilingKnown: boolean;
  readonly rain: number | null;
  readonly storm: Hour['storm'];
  readonly risks: Hour['risks'];
  /** Wind change within the height of a tow line; null at slopes. */
  readonly jump: number | null;
}

/** Wind above launch from which the lee of a ridge can be turbulent, m/s. */
const LEE = kmh(20);
/** Flying is legal until the end of civil twilight, with the sun 6° below the horizon. */
const TWILIGHT_DEG = -6;
export const isDark = ({ lat, lon }: LatLon, at: number): boolean =>
  !solarPosition(lat, lon, at, TWILIGHT_DEG).isDaylight;
/** `ms` is the moment, if it is not the one of the hour. */
export const airOver = (hour: Hour, place: LatLon, ms = hour.at): AirAt => ({
  air: read(hour),
  dark: isDark(place, ms)
});
/** The lowest closed cloud layer. */
export const closedDeck = ({ decks }: Air): Deck | null =>
  minBy(
    decks.filter(({ cover }) => cover > RULES.coverBroken),
    ({ lo }) => lo
  );

/** Climbs that are strong enough, without a thunderstorm. */
export const isLifting = <F extends Pick<Facts, 'climb' | 'storm'>>(air: F): air is F & { readonly climb: number } =>
  rises(air.climb) && !isStormy(air.storm);

/** Wind at a height above the sea, m/s. */
export const windOver = (hour: Hour, z: number): Wind | null => windAt(hour, z);
/** Height above a landing field at which its wind is read, m. */
const OVER_LANDING = 40;
export const windOnLanding = (hour: Hour, ground: number): Wind | null => windOver(hour, ground + OVER_LANDING);

export function facts(hour: Hour, spot: Spot): Facts {
  const { air, dark } = airOver(hour, spot);
  const deck = closedDeck(air);
  const wind = windAt(hour, spot.alt + RULES.overLaunch);
  /* the ground of a coarse model can be above the launch */
  const ground = Math.max(spot.alt, hour.ground);
  const aloft = windAt(hour, ground + RULES.aloft);
  const open = spot.sectors.every(fit => fit === 2);
  const fitOf = (from: number): Fit => spot.sectors[octant(from)] ?? 0;
  return {
    hour,
    air,
    wind,
    gust: hour.gust !== null && wind && hour.gust < wind.speed ? null : hour.gust,
    aloft,
    above: strongestWind(hour, ground, ground + RULES.aloft),
    fit: open ? 2 : wind && (wind.speed < kmh(5) ? 2 : fitOf(wind.from)),
    lee: open ? false : aloft && aloft.speed >= LEE && fitOf(aloft.from) === 0,
    climb: hour.lift.climb,
    top: air.lift?.top ?? null,
    deck,
    ceiling: deck && air.cumulus !== null ? Math.min(deck.lo, air.cumulus) : (deck?.lo ?? air.cumulus),
    isCeilingKnown: !air.unplaced.length && !air.missing.has('cloud'),
    rain: hour.rain,
    storm: hour.storm,
    risks: hour.risks,
    dark,
    jump: spot.flat ? jump(hour, ground) : null
  };
}
