/** The ground of a place, which is higher or lower than that of the forecast. */
import { DRY_LAPSE_RATE_K_PER_M as DRY } from '@av/thermodynamics/constants';
import type { Hour } from '../hour.ts';
import { clamp, isNum, mix } from '../math.ts';
import { airAt } from './column.ts';

/** The lift of the forecast does not start farther below its ground, m. */
const DEEPEST_M = 1000;
const NO_AIR = { temp: null, dew: null } as const;
/** The column of an hour that the air at a launch is read from. */
type GroundColumn = Pick<Hour, 'ground' | 'temp' | 'dew' | 'u' | 'v' | 'levels'>;
/** The lowest this many metres of the forecast: below its ground its air keeps their lapse, and above it the 2 m offset fades over them, m. */
const LOWEST_M = 300;

/**
 * Temperature and dew point 2 m above ground at a height. The temperature is that of the forecast, moved from its own
 * ground along the free air, and below it along the lapse of its lowest 300 m, between none and dry adiabatic. Above
 * that ground, the gap between its 2 m air and the free air fades to none over those 300 m, so a ridge over a cold
 * pool reads the forecast's air around it, a warm nose too. In a valley's cold pool this tends to read warm over
 * ICON-EU; GFS's own 2 m value can run colder. The dew point is the profile's at or above that ground, and below it the
 * forecast's at constant mixing ratio, which air keeps unless it condenses (Stull, Practical Meteorology, eq. 4.4);
 * never above the temperature. With too few levels the temperature is the forecast's, and below its ground the dew
 * point too. Both are null more than 1,000 m below that ground.
 */
export function groundAir(
  hour: GroundColumn,
  z: number
): { readonly temp: number | null; readonly dew: number | null } {
  const { ground, temp, dew, levels } = hour;
  if (ground - z > DEEPEST_M) return NO_AIR;
  const known = levels.flatMap(({ z: height, temp: warm }) =>
    height > ground && isNum(warm) ? [{ z: height, warm }] : []
  );
  const [first, second] = known;
  const moist = z < ground ? downTo(dew, ground, z) : (airAt(hour, z)?.dew ?? null);
  if (temp === null || !first || !second) {
    /* a temperature that stays the forecast's keeps the forecast's dew point too, so the spread does not shrink */
    const kept = z < ground ? dew : moist;
    return { temp, dew: temp === null || kept === null ? null : Math.min(temp, kept) };
  }
  const falls = clamp((first.warm - second.warm) / (second.z - first.z), 0, DRY);
  const atGround = first.warm + falls * (first.z - ground);
  const free = (): number => {
    if (z < ground) return atGround + lowest(hour, temp) * (ground - z);
    if (z <= first.z) return first.warm + falls * (first.z - z);
    const above = known.findIndex(level => level.z >= z);
    if (above < 0) return atGround;
    const [a, b] = [known[above - 1]!, known[above]!];
    return mix(a.warm, b.warm, (z - a.z) / (b.z - a.z));
  };
  const kept = z <= ground ? 1 : Math.max(0, 1 - (z - ground) / LOWEST_M);
  const warm = free() + (temp - atGround) * kept;
  return { temp: warm, dew: moist === null ? null : Math.min(warm, moist) };
}
/** The lapse from the forecast's 2 m `temp` up its lowest 300 m, none to dry adiabatic, K/m; dry if it ends lower. */
function lowest(hour: GroundColumn, temp: number): number {
  const top = airAt(hour, hour.ground + LOWEST_M)?.temp;
  return top === undefined ? DRY : clamp((temp - top) / (LOWEST_M - 2), 0, DRY);
}
/**
 * The dew point of air that keeps its mixing ratio changes by this much per metre of height, K/m (Stull, Practical
 * Meteorology, ch. 5, the dew-point lapse rate). Over 1,000 m it is within 0.4 °C of the exact value for dew points
 * from -20 to 20 °C, and within 0.15 °C from -5 °C up.
 */
const DEW_LAPSE_K_PER_M = 0.0018;
/** A dew point at the forecast's ground carried to `z` below it at the same mixing ratio. */
const downTo = (dew: number | null, ground: number, z: number): number | null =>
  dew === null ? null : dew + DEW_LAPSE_K_PER_M * (ground - z);

/** Down to this far below its ground a forecast stands for the air of the real terrain, m. */
const BELOW_M = 50;
export const isInAir = ({ ground }: Pick<Hour, 'ground'>, z: number): boolean => z >= ground - BELOW_M;
