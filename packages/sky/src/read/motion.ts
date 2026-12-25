/** Air that moves without thermals, and air that holds them down. */
import { at, liquidRh } from '../air.ts';
import type { Hour, Level } from '../hour.ts';
import { clamp, isNum } from '../math.ts';
import { isStormy, RULES as R } from '../rules.ts';
import { bands, lapse } from './column.ts';
import type { Band, Deck, Heap, Lid } from './model.ts';

/** Bands no farther apart than this are one, m. */
const JOIN = { lid: 150, wave: 300, shear: 200, icing: 100 };
/** A lid that begins this close to the ground lies on it, m. */
const ON_GROUND = 40;
/** Every lid shows. */
const WEAKEST = 0.25;
/** Layers that get warmer with height, up to `ceiling`. */
export const lidsOf = (levels: readonly Level[], ground: number, ceiling: number): Lid[] =>
  bands(
    levels,
    (below, above) => {
      const warming = lapse(below, above);
      return warming !== null && warming > 0 && below.z < ceiling ? warming : null;
    },
    JOIN.lid
  ).flatMap(band => {
    const gain = (at(levels, 'temp', band.hi) ?? 0) - (at(levels, 'temp', band.lo) ?? 0);
    if (gain < R.lidGain) return [];
    const strength = clamp(gain / R.lidStrong, WEAKEST, 1);
    return [{ ...band, gain, strength, onGround: band.lo - ground < ON_GROUND }];
  });

/** Air that cools this much with every kilometre mixes by itself, °C. */
const DRY_LAPSE = -9.8;
/** Waves begin this far above the mixed air, m. */
const OVER_MIXED = 20;
/** Wide areas of rising and sinking air above the mixed air. Rain and storms move air too, so they say nothing then. */
export function waveAndSink(
  { storm, rain }: Hour,
  levels: readonly Level[],
  mixed: number
): { readonly wave: Band[]; readonly sink: Band[] } {
  if (isStormy(storm) || (rain ?? 0) >= R.waveRain) return { wave: [], sink: [] };
  const rising = (below: Level, above: Level): number | null => {
    const layered = below.z > mixed + OVER_MIXED && (lapse(below, above) ?? DRY_LAPSE) > R.waveLapse;
    return layered && isNum(below.up) && isNum(above.up) ? (below.up + above.up) / 2 : null;
  };
  const windy = ({ u, v }: Level) => isNum(u) && isNum(v) && Math.hypot(u, v) >= R.waveWind;
  return {
    wave: bands(
      levels,
      (below, above) => {
        const up = rising(below, above);
        return up !== null && up >= R.waveUp && windy(above) ? up : null;
      },
      JOIN.wave
    ),
    sink: bands(
      levels,
      (below, above) => {
        const up = rising(below, above);
        return up !== null && up <= -R.sinkDown ? -up : null;
      },
      JOIN.wave
    )
  };
}

/** Shear is looked for from this far over the ground to this far over the mixed air, between levels at least this far apart, m. */
const SHEAR = { from: 60, over: 200, step: 40 };
/** Where the wind changes with height fast enough to tear thermals. */
export const shearOf = ({ ground }: Hour, levels: readonly Level[], mixed: number): Band[] =>
  bands(
    levels.filter(({ z }) => z <= mixed + SHEAR.over),
    (below, above) => {
      if (!isNum(below.u) || !isNum(below.v) || !isNum(above.u) || !isNum(above.v)) return null;
      if (above.z - below.z < SHEAR.step || below.z < ground + SHEAR.from) return null;
      const change = (Math.hypot(above.u - below.u, above.v - below.v) / (above.z - below.z)) * 1000;
      return change >= R.shear ? change : null;
    },
    JOIN.shear
  );

/** Ice is a matter for layers that cover more than this share of the sky. */
const ICE_COVER = 0.4;
/** Cloud that is colder than freezing and still wet. */
export function icingOf(levels: readonly Level[], decks: readonly Deck[], heap: Heap | null): Band[] {
  const within = ({ lo, hi }: Band, z: number) => z >= lo && z <= hi;
  const inCloud = (z: number) =>
    decks.some(deck => deck.cover > ICE_COVER && within(deck, z)) || (heap !== null && within(heap, z));
  return bands(
    levels,
    (below, above) => {
      const z = (below.z + above.z) / 2;
      const temp = at(levels, 'temp', z);
      const dew = at(levels, 'dew', z);
      if (temp === null || dew === null || temp > 0 || temp < R.iceCold) return null;
      return liquidRh(temp, Math.min(temp, dew)) >= R.iceRh && inCloud(z) ? 1 : null;
    },
    JOIN.icing
  );
}
