/** Light, layers of cloud and lines on the slopes of the 3D view at one moment. */
import type { Moment } from '@av/map/relief';
import type { LatLon } from '@av/pilot';
import { isStormy, isWet, RULES, type Air, type Hour } from '@av/sky';
import { solarPosition } from '@av/solar';
import { isDark } from '../../core/state.ts';
import { msOf } from '../../core/world.ts';

/** Higher inversions do not matter for the valley, m. */
const LOW_LID = 3600;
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
  const { heap, veil } = air;
  return Math.max((deck?.cover ?? 0) * 0.85, isStormy(air.storm) ? 0.85 : 0, veil * 0.35, (heap?.cover ?? 0) * 0.2);
}
/** Fog, as thick as it is high above the valley, unless a closed layer hides it. */
function layerOf(air: Air, deck: Deck | null): Moment['deck'] {
  const { fog, hour } = air;
  if (fog !== null && (deck?.cover ?? 0) <= RULES.coverBroken) return { base: hour.ground ?? fog, top: fog, cover: 1 };
  return deck && { base: deck.lo, top: deck.hi, cover: deck.cover };
}
function lidOf({ lids }: Air): Moment['lid'] {
  const lid = lids.find(({ hi }) => hi < LOW_LID);
  return lid ? { at: lid.onGround ? lid.hi : lid.lo, strength: lid.strength } : null;
}
function linesOf(air: Air, deck: Deck | null): Moment['lines'] {
  const { lift, heap, freeze, storm } = air;
  const lifts = lift !== null && !isStormy(storm);
  const showsBase = heap !== null && (deck?.cover ?? 0) <= RULES.coverBroken;
  return [lifts ? 1 : 0, showsBase ? 0.8 : 0, freeze !== null && freeze < FREEZES ? 0.85 : 0];
}

/** Without a forecast there is only the light. */
const NOTHING: Omit<Moment, 'sun' | 'night' | 'heights'> = {
  dull: 0,
  wet: false,
  lid: null,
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
  readonly heights: Moment['heights'];
  /** Lines on the slopes for the top of the lift, cloud base and freezing level. */
  readonly hasLines: boolean;
}
export function momentOf({ place, t, hour, air, heights, hasLines }: Scene): Moment {
  const sun = solarPosition(place.lat, place.lon, msOf(t));
  const plain = { ...NOTHING, sun: { height: sun.elevationDeg, from: sun.azimuthDeg }, night: isDark(), heights };
  if (!air) return plain;
  const { lift, heap } = air;
  const deck = thickest(air);
  return {
    ...plain,
    dull: dullness(air, deck),
    wet: isWet(hour?.rain),
    lid: lidOf(air),
    deck: layerOf(air, deck),
    storm: isStormy(air.storm) ? (heap?.lo ?? lift?.top ?? 0) : null,
    lines: hasLines ? linesOf(air, deck) : NOTHING.lines
  };
}
