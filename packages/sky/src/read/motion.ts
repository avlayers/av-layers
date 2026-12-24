/** Air that moves without thermals, and air that holds them down. */
import { at, liquidRh } from '../air.ts';
import type { Hour, Level } from '../hour.ts';
import { isNum } from '../math.ts';
import { RULES as R } from '../rules.ts';
import { bands, lapse } from './column.ts';
import type { Band, Deck, Heap, Lid } from './model.ts';

/** Layers that get warmer with height, up to `ceiling`. */
export const lidsOf = (levels: readonly Level[], ground: number, ceiling: number): Lid[] =>
  bands(
    levels,
    (below, above) => {
      const warming = lapse(below, above);
      return warming !== null && warming > 0 && below.z < ceiling ? warming : null;
    },
    R.lidJoin
  ).flatMap(band => {
    const gain = (at(levels, 'temp', band.hi) ?? 0) - (at(levels, 'temp', band.lo) ?? 0);
    if (gain < R.lidGain) return [];
    return [{ ...band, gain, strong: gain >= R.lidStrong, onGround: band.lo - ground < 40 }];
  });

/** Wide areas of rising and sinking air above the mixed air. Rain and storms move air too, so they say nothing then. */
export function waveAndSink(
  { storm, rain }: Hour,
  levels: readonly Level[],
  mixed: number
): { readonly wave: Band[]; readonly sink: Band[] } {
  if ((storm ?? 0) >= 2 || (rain ?? 0) >= 0.5) return { wave: [], sink: [] };
  const rising = (below: Level, above: Level): number | null => {
    const layered = below.z > mixed + 20 && (lapse(below, above) ?? -9.8) > R.waveLapse;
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
      300
    ),
    sink: bands(
      levels,
      (below, above) => {
        const up = rising(below, above);
        return up !== null && up <= -R.sinkDown ? -up : null;
      },
      300
    )
  };
}

/** Where the wind changes with height fast enough to tear thermals. */
export const shearOf = ({ ground }: Hour, levels: readonly Level[], mixed: number): Band[] =>
  bands(
    levels.filter(({ z }) => z <= mixed + 200),
    (below, above) => {
      if (!isNum(below.u) || !isNum(below.v) || !isNum(above.u) || !isNum(above.v)) return null;
      if (above.z - below.z < 40 || below.z < ground + 60) return null;
      const change = (Math.hypot(above.u - below.u, above.v - below.v) / (above.z - below.z)) * 1000;
      return change >= R.shear ? change : null;
    },
    200
  );

/** Cloud that is colder than freezing and still wet. */
export function icingOf(levels: readonly Level[], decks: readonly Deck[], heap: Heap | null): Band[] {
  const within = ({ lo, hi }: Band, z: number) => z >= lo && z <= hi;
  const inCloud = (z: number) =>
    decks.some(deck => deck.cover > 0.4 && within(deck, z)) || (heap !== null && within(heap, z));
  return bands(
    levels,
    (below, above) => {
      const z = (below.z + above.z) / 2;
      const temp = at(levels, 'temp', z);
      const dew = at(levels, 'dew', z);
      if (temp === null || dew === null || temp > 0 || temp < R.iceCold) return null;
      return liquidRh(temp, Math.min(temp, dew)) >= R.iceRh && inCloud(z) ? 1 : null;
    },
    100
  );
}
