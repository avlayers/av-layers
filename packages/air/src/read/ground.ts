/** The ground of a place, which is higher or lower than that of the forecast. */
import { DRY_LAPSE_RATE_K_PER_M as DRY } from '@av/thermodynamics/constants';
import type { Hour } from '../hour.ts';
import { clamp, isNum, mix } from '../math.ts';

/** The lift of the forecast does not start farther below its ground, m. */
const DEEPEST_M = 1000;
/**
 * Temperature 2 m above ground at a height: that of the forecast, moved from its own ground along the free air, and dry adiabatic below it.
 * Where that is not possible, the one of the forecast.
 */
export function groundTemp(
  { ground, temp, levels }: Pick<Hour, 'ground' | 'temp' | 'levels'>,
  z: number
): number | null {
  const known = levels.flatMap(({ z: height, temp: warm }) =>
    height > ground && isNum(warm) ? [{ z: height, warm }] : []
  );
  const [first, second] = known;
  if (temp === null || !first || !second || ground - z > DEEPEST_M) return temp;
  const falls = clamp((first.warm - second.warm) / (second.z - first.z), 0, DRY);
  const atGround = first.warm + falls * (first.z - ground);
  const free = (): number => {
    if (z < ground) return atGround + DRY * (ground - z);
    if (z <= first.z) return first.warm + falls * (first.z - z);
    const above = known.findIndex(level => level.z >= z);
    if (above < 0) return atGround;
    const [a, b] = [known[above - 1]!, known[above]!];
    return mix(a.warm, b.warm, (z - a.z) / (b.z - a.z));
  };
  return free() + temp - atGround;
}

/** Down to this far below its ground a forecast stands for the air of the real terrain, m. */
const BELOW_M = 50;
export const isInAir = ({ ground }: Pick<Hour, 'ground'>, z: number): boolean => z >= ground - BELOW_M;
