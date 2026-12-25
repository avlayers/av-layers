/** What the light and the slopes of the 3D view show of the air at one moment. */
import type { Moment } from '@av/map/relief';
import type { LatLon } from '@av/pilot';
import { RULES, type Air, type Hour } from '@av/sky';
import { clamp } from '@av/sky/math';
import { solarPosition } from '@av/solar';
import { isDark } from '../../core/state.ts';
import { clockNow } from '../../core/world.ts';

/** A lid higher than this has nothing to do with the valley, m. */
const LOW_LID = 3600;
/** A layer thinner than this is not drawn; from this on it hides the base of the heaps. Shares of the sky. */
const THIN = 0.06;
const HIDES = 0.35;
/** Freezing heights over the mountains do not show, m. */
const FREEZES = 3500;
/** Rain that wets the ground, mm/h. */
const WET = 0.3;
type Deck = Air['decks'][number];

export const isStormy = (air: Air | null): boolean => (air?.storm ?? 0) >= 2;
const thickest = ({ decks }: Air): Deck | null =>
  decks
    .filter(({ cover, level }) => cover > THIN && level !== 'high')
    .reduce<Deck | null>((best, deck) => (deck.cover > (best?.cover ?? 0) ? deck : best), null);
/** 0 a clear sky, 1 a grey one. */
function dullness(air: Air, deck: Deck | null): number {
  const { heap, veil } = air;
  return Math.max((deck?.cover ?? 0) * 0.85, isStormy(air) ? 0.85 : 0, veil * 0.35, (heap?.cover ?? 0) * 0.2);
}
function lidOf({ lids }: Air): Moment['lid'] {
  const lid = lids.find(({ hi }) => hi < LOW_LID);
  return lid ? { at: lid.onGround ? lid.hi : lid.lo, strength: clamp(lid.gain / 5, 0.25, 0.9) } : null;
}
function linesOf(air: Air, deck: Deck | null): Moment['lines'] {
  const { lift, heap, freeze } = air;
  const lifts = lift !== null && lift.climb >= RULES.climbMin && !isStormy(air);
  const showsBase = heap !== null && (deck?.cover ?? 0) <= HIDES;
  return [lifts ? 1 : 0, showsBase ? 0.8 : 0, freeze !== null && freeze < FREEZES ? 0.85 : 0];
}

/** While nobody knows the air the sun of a fine day shines. */
export const NO_MOMENT: Moment = {
  sun: { height: 40, from: 180 },
  dull: 0,
  night: false,
  wet: false,
  lid: null,
  deck: null,
  storm: null,
  lines: [0, 0, 0],
  heights: () => [0, 0, 0]
};
interface Scene {
  readonly place: LatLon;
  readonly t: number;
  /** null where nobody knows it. */
  readonly hour: Hour | null;
  readonly air: Air | null;
  readonly heights: Moment['heights'];
  /** The heights that matter are drawn on the slopes. */
  readonly hasLines: boolean;
}
export function momentOf({ place, t, hour, air, heights, hasLines }: Scene): Moment {
  const sun = solarPosition(place.lat, place.lon, clockNow().ms(t));
  const plain = { ...NO_MOMENT, sun: { height: sun.elevationDeg, from: sun.azimuthDeg }, night: isDark(), heights };
  if (!air) return plain;
  const { lift, heap } = air;
  const deck = thickest(air);
  return {
    ...plain,
    dull: dullness(air, deck),
    wet: (hour?.rain ?? 0) > WET,
    lid: lidOf(air),
    deck: deck && { base: deck.lo, top: deck.hi, cover: deck.cover },
    storm: isStormy(air) ? (heap?.lo ?? lift?.top ?? 0) : null,
    lines: hasLines ? linesOf(air, deck) : NO_MOMENT.lines
  };
}
