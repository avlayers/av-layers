/** Vertical motion without thermals, and inversions. */
import { THERMODYNAMIC_CONSTANTS } from '@av/thermodynamics/constants';
import { at, liquidRh } from '../air.ts';
import type { Hour, Level } from '../hour.ts';
import { clamp, isNum } from '../math.ts';
import { isStormy, RULES as R } from '../rules.ts';
import { bands, lapse } from './column.ts';
import type { Band, Deck, Inversion, ThermalCloud } from './model.ts';

/** Layers at most this far apart are one, m. */
const JOIN = { inversion: 150, wave: 300, shear: 200, icing: 100 };
/** An inversion that starts this close to the ground is on the ground, m. */
const ON_GROUND = 40;
/** Least strength, so every inversion is visible. */
const MIN_STRENGTH = 0.25;
/** Layers in which the temperature increases with height, up to `ceiling`. */
export const inversionsOf = (levels: readonly Level[], ground: number, ceiling: number): Inversion[] =>
  bands(
    levels,
    (below, above) => {
      const warming = lapse(below, above);
      return warming !== null && warming > 0 && below.z < ceiling ? warming : null;
    },
    JOIN.inversion
  ).flatMap(band => {
    const gain = (at(levels, 'temp', band.hi) ?? 0) - (at(levels, 'temp', band.lo) ?? 0);
    if (gain < R.inversionGain) return [];
    const strength = clamp(gain / R.inversionStrong, MIN_STRENGTH, 1);
    return [{ ...band, gain, strength, onGround: band.lo - ground < ON_GROUND }];
  });

/** Air with this lapse rate mixes without wind, °C per km. */
const DRY_LAPSE = -THERMODYNAMIC_CONSTANTS.dryLapseRateKperM * 1000;
/** Waves start this far above the mixed air, m. */
const OVER_MIXED = 20;
/** Large areas of rising and sinking air above the mixed air. Not with rain or storms, because they move air as well. */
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

/** Shear is searched from this height above the ground to this height above the mixed air, between levels at least this far apart, m. */
const SHEAR = { from: 60, over: 200, step: 40 };
/** Layers in which the wind changes with height enough to tear thermals. */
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

/** Least cover of a layer for icing. */
const ICE_COVER = 0.4;
/** Clouds with supercooled water. */
export function icingOf(levels: readonly Level[], decks: readonly Deck[], thermalCloud: ThermalCloud | null): Band[] {
  const within = ({ lo, hi }: Band, z: number) => z >= lo && z <= hi;
  const inCloud = (z: number) =>
    decks.some(deck => deck.cover > ICE_COVER && within(deck, z)) || (thermalCloud !== null && within(thermalCloud, z));
  return bands(
    levels,
    (below, above) => {
      const z = (below.z + above.z) / 2;
      if (!inCloud(z)) return null;
      const temp = at(levels, 'temp', z);
      const dew = at(levels, 'dew', z);
      if (temp === null || dew === null || temp > 0 || temp < R.iceCold) return null;
      return liquidRh(temp, Math.min(temp, dew)) >= R.iceRh ? 1 : null;
    },
    JOIN.icing
  );
}
