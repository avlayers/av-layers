/** What one hour of air means at one place: only numbers a pilot compares with a limit, and null for every one the forecast lacks. */
import { isStormy, jump, read, rises, RULES, strongestWind, windAt, type Air, type Deck, type Hour } from '@av/sky';
import { leastBy } from '@av/sky/math';
import { solarPosition } from '@av/solar';
import { octant, type LatLon, type Pos } from './geo.ts';
import { kmh } from './limits.ts';

/** How well a wind suits a launch: 2 good, 1 possible, 0 no. */
export type Fit = 0 | 1 | 2;
export interface Spot {
  readonly id: string;
  readonly name: string;
  /** Village or region, to tell namesakes apart. */
  readonly area: string;
  readonly lat: number;
  readonly lon: number;
  readonly at: Pos;
  /** Metres above sea level. */
  readonly alt: number;
  /** Winds the launch works in, eight sectors from north. None while the ground is not known (`isBare`). */
  readonly sectors: readonly Fit[];
  /** Nobody listed the sectors: they come from the shape of the ground. */
  readonly guessed: boolean;
  /** A tow field, a meadow or a landing: any wind direction will do. */
  readonly flat: boolean;
  /** Degrees the slope faces, null on flat ground. */
  readonly faces: number | null;
  /** A launch of the catalogue, or a place the pilot picked. */
  readonly kind: 'launch' | 'pin';
  /** Nobody, or no paraglider, may launch there; null where the catalogue leaves that open. */
  readonly closed: boolean | null;
  /** The launch at its source: rules, access, who to ask. */
  readonly page?: string;
}

/** Speed in m/s and the direction it blows from, degrees. */
export interface Blow {
  readonly speed: number;
  readonly from: number;
}

export interface Facts {
  readonly hour: Hour;
  readonly air: Air;
  /** On launch. */
  readonly wind: Blow | null;
  /** The model knows gusts at its own ground alone. Weaker than the wind on launch they say nothing about it: null. */
  readonly gust: number | null;
  /** `RULES.aloft` above launch: the wind that comes over the ridge, and the strongest wind on the way up there, m/s. */
  readonly aloft: Blow | null;
  readonly above: number | null;
  readonly fit: Fit | null;
  /** The wind up there comes from behind the launch, strong enough to roll over it. */
  readonly lee: boolean | null;
  /** Average climb, and the height it ends at. */
  readonly climb: number | null;
  readonly top: number | null;
  /** The lowest layer that closes the sky, and the lowest cloud over the place: that layer, or the base of the cumulus, m above the sea. */
  readonly deck: Deck | null;
  readonly ceiling: number | null;
  /** False if the forecast has cloud without a base, or no cloud cover at all. */
  readonly isCeilingKnown: boolean;
  readonly rain: number | null;
  readonly storm: Hour['storm'];
  readonly risks: Hour['risks'];
  readonly dark: boolean;
  /** Change of wind a tow line has to cross; null away from flat ground. */
  readonly jump: number | null;
}

/** Wind aloft from here on can turn the lee side of a ridge rough. */
const LEE = kmh(20);
/** Flying is legal until civil twilight ends: the sun 6° under the horizon. */
const TWILIGHT_DEG = -6;
export const isDark = ({ lat, lon }: LatLon, at: number): boolean =>
  !solarPosition(lat, lon, at, TWILIGHT_DEG).isDaylight;
/** The lowest layer that closes the sky. */
export const closedDeck = ({ decks }: Air): Deck | null =>
  leastBy(
    decks.filter(({ cover }) => cover > RULES.coverBroken),
    ({ lo }) => lo
  );

/** Climbs to count on: strong enough, and without a storm that ends them. */
export const isLifting = <F extends Pick<Facts, 'climb' | 'storm'>>(air: F): air is F & { readonly climb: number } =>
  rises(air.climb) && !isStormy(air.storm);

/** Wind at a height above the sea, m/s. */
export const windOver = (hour: Hour, z: number): Blow | null => windAt(hour, z);
/** The wind of a landing field is read this far over its ground, m. */
const OVER_LANDING = 40;
export const windOnLanding = (hour: Hour, ground: number): Blow | null => windOver(hour, ground + OVER_LANDING);

export function facts(hour: Hour, spot: Spot): Facts {
  const air = read(hour);
  const deck = closedDeck(air);
  const wind = windAt(hour, spot.alt + RULES.overLaunch);
  /* a coarse model can have its ground above a launch, and no air under it */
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
    dark: isDark(spot, hour.at),
    jump: spot.flat ? jump(hour, ground) : null
  };
}
