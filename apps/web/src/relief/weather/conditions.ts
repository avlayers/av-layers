/** Light, layers of cloud and lines on the slopes of the 3D view at one moment. */
import type { Conditions } from '@av/map/relief';
import type { LatLon } from '@av/pilot';
import { isCeiling, isStormy, isWet, type Air, type Hour } from '@av/sky';
import { solarPosition } from '@av/solar';
import { msOf } from '../../core/clock.ts';
import { isDark } from '../../core/state.ts';

/** Higher inversions do not matter for the valley, m. */
const LOW_INVERSION = 3600;
/** Least cover of a layer that is drawn, 0 to 1. */
const THIN = 0.06;
/** A freezing level above this is not drawn, m. */
const FREEZES = 3500;
type Deck = Air['decks'][number];

const thickest = ({ decks }: Air): Deck | null =>
  decks
    .filter(({ cover, level }) => cover > THIN && level !== 'high')
    .reduce<Deck | null>((best, deck) => (deck.cover > (best?.cover ?? 0) ? deck : best), null);
/** 0 for a clear sky, 1 for a grey one. */
function dullness(air: Air, deck: Deck | null): number {
  const { thermalCloud, highCloud } = air;
  return Math.max(
    (deck?.cover ?? 0) * 0.85,
    isStormy(air.storm) ? 0.85 : 0,
    highCloud * 0.35,
    (thermalCloud?.cover ?? 0) * 0.2
  );
}
/** Fog, as thick as it is high above the valley, unless a closed layer hides it. */
function layerOf(air: Air, deck: Deck | null): Conditions['deck'] {
  const { fog, hour } = air;
  if (fog !== null && !isCeiling(deck?.cover ?? 0)) return { base: hour.ground ?? fog, top: fog, cover: 1 };
  return deck && { base: deck.lo, top: deck.hi, cover: deck.cover };
}
function lidOf({ inversions }: Air): Conditions['inversion'] {
  const inversion = inversions.find(({ hi }) => hi < LOW_INVERSION);
  return inversion ? { at: inversion.onGround ? inversion.hi : inversion.lo, strength: inversion.strength } : null;
}
function linesOf(air: Air, deck: Deck | null): Conditions['lines'] {
  const { lift, thermalCloud, freezingLevel, storm } = air;
  const lifts = lift !== null && !isStormy(storm);
  const showsBase = thermalCloud !== null && !isCeiling(deck?.cover ?? 0);
  return [lifts ? 1 : 0, showsBase ? 0.8 : 0, freezingLevel !== null && freezingLevel < FREEZES ? 0.85 : 0];
}

/** Without a forecast there is only the light. */
const NOTHING: Omit<Conditions, 'sun' | 'night' | 'heights'> = {
  overcast: 0,
  isRaining: false,
  inversion: null,
  deck: null,
  storm: null,
  lines: [0, 0, 0]
};
interface Scene {
  readonly place: LatLon;
  readonly t: number;
  /** Null without a forecast. */
  readonly hour: Hour | null;
  readonly air: Air | null;
  readonly heights: Conditions['heights'];
  /** Lines on the slopes for the top of the lift, cloud base and freezing level. */
  readonly hasLines: boolean;
}
export function conditionsOf({ place, t, hour, air, heights, hasLines }: Scene): Conditions {
  const sun = solarPosition(place.lat, place.lon, msOf(t));
  const plain = { ...NOTHING, sun: { height: sun.elevationDeg, from: sun.azimuthDeg }, night: isDark(), heights };
  if (!air) return plain;
  const { lift, thermalCloud } = air;
  const deck = thickest(air);
  return {
    ...plain,
    overcast: dullness(air, deck),
    isRaining: isWet(hour?.rain),
    inversion: lidOf(air),
    deck: layerOf(air, deck),
    storm: isStormy(air.storm) ? (thermalCloud?.lo ?? lift?.top ?? 0) : null,
    lines: hasLines ? linesOf(air, deck) : NOTHING.lines
  };
}
