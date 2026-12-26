/** Fog, the freezing level, and precipitation. */
import { liquidRh, pressureAt, wetBulb } from '../air.ts';
import type { Hour, Level } from '../hour.ts';
import { isWet, RULES as R } from '../rules.ts';
import { moistureOf } from './column.ts';
import type { Band, Deck, Precipitation, ThermalCloud } from './model.ts';

/** Top of the saturated air at the ground; null if the ground is not saturated. */
function saturatedTop(levels: readonly Level[]): number | null {
  let top: number | null = null;
  for (const level of levels) {
    const air = moistureOf(level);
    if (!air) continue;
    if (liquidRh(air.temp, air.dew) < R.groundFull) break;
    top = level.z;
  }
  return top;
}
interface LowClouds {
  /** Top of the fog, or null. */
  readonly fog: number | null;
  /** All cloud layers, including those on the ground. */
  readonly layers: readonly Deck[];
  /** The layers to draw. Fog is drawn as fog, and only layers well above it are drawn as layers. */
  readonly decks: readonly Deck[];
}
/** Depth of fog without a top in the profile, m. A separate layer has to end this far above the fog and start this far above it. */
const THIN_FOG = 120;
const OVER_FOG = { ends: 400, begins: 200 };
export function lowCloudsOf(hour: Hour, levels: readonly Level[], found: readonly Deck[]): LowClouds {
  const { ground, cover, sight } = hour;
  const top = saturatedTop(levels);
  const deep = top === null ? 0 : top - ground;
  const isDamp = deep >= R.fogMin && deep <= R.fogDeep;
  const foggy = top !== null && isDamp && (cover.low ?? cover.all ?? 1) > R.coverBroken;
  const isOnGround = ({ lo }: Deck): boolean => lo - ground < R.fogBase;
  const isDeep = ({ hi }: Deck): boolean => hi - ground > R.fogDeep;
  /* humid air at the ground below a mostly clear sky is no cloud */
  const isCloud = (deck: Deck): boolean => !isOnGround(deck) || foggy || isDeep(deck) || deck.cover > R.coverBroken;
  /* the base of a rain cloud is a little above the ground */
  const withRainBase = (deck: Deck): Deck =>
    isOnGround(deck) && isDeep(deck) && !foggy ? { ...deck, lo: ground + R.lowBase } : deck;
  const layers = found.filter(isCloud).map(withRainBase);
  const besideFog = (deck: Deck): Deck[] => {
    if (!foggy || !isOnGround(deck)) return [deck];
    return deck.hi > top + OVER_FOG.ends ? [{ ...deck, lo: top + OVER_FOG.begins }] : [];
  };
  const thin = sight !== null && sight < R.fogSight ? ground + THIN_FOG : null;
  return { fog: foggy ? top : thin, layers, decks: layers.flatMap(besideFog) };
}

/** The greatest height at which a value falls to a limit, going up; null if it does not. */
function lastFall(values: readonly (readonly [z: number, value: number])[], limit: number): number | null {
  const i = values.findLastIndex(([, value], n) => n > 0 && values[n - 1][1] > limit && value <= limit);
  if (i < 0) return null;
  const [[low, warm], [high, cold]] = [values[i - 1], values[i]];
  return low + ((high - low) * (warm - limit)) / (warm - cold);
}
type Measured = Level & { readonly temp: number };
const measured = (levels: readonly Level[]): Measured[] =>
  levels.filter((level): level is Measured => level.temp !== null && Number.isFinite(level.temp));
/** The greatest height with 0 °C, or the ground if it is below 0 °C at all heights. */
export function freezingHeight(all: readonly Level[], ground: number): number | null {
  const levels = measured(all).map(({ z, temp }) => [z, temp] as const);
  return lastFall(levels, 0) ?? (levels.length && levels[0][1] <= 0 ? ground : null);
}
/** Temperatures for freezing and melting, °C; the greatest height of the cold air and the least depth of the warm air above it, m. */
const WARM_NOSE = { cold: -0.5, warm: 0.5, floor: 1500, reach: 3500 };
/** Whether there is a warm layer above freezing ground. */
export function warmNoseOf(all: readonly Level[], ground: number): Band | null {
  const levels = measured(all);
  const floor = levels.find(({ temp, z }) => temp <= WARM_NOSE.cold && z < ground + WARM_NOSE.floor);
  const isWarm = ({ temp, z }: Measured, from: number): boolean =>
    z > from && z <= from + WARM_NOSE.reach && temp > WARM_NOSE.warm;
  const warm = floor ? levels.filter(level => isWarm(level, floor.z)) : [];
  if (!warm.length) return null;
  return { lo: warm[0].z, hi: warm.at(-1)!.z, value: Math.max(...warm.map(({ temp }) => temp)) };
}

/** Greatest temperature of the ground for freezing rain, °C. */
const FREEZING_RAIN = 0.5;
/** Snow, sleet or rain, from the wet-bulb temperature at the ground. */
function kindOf(hour: Hour, warmNose: Band | null): Precipitation['kind'] {
  const { temp, dew, pressure, ground } = hour;
  if (temp === null) return 'rain';
  if (warmNose && temp <= FREEZING_RAIN) return 'freezing-rain';
  const bulb = wetBulb(temp, dew === null ? temp - 1 : Math.min(temp, dew), pressure ?? pressureAt(ground));
  if (bulb <= R.snow) return warmNose ? 'sleet' : 'snow';
  return bulb <= R.sleet ? 'sleet' : 'rain';
}
/** The height at which snow melts, which falls from above. */
function meltingHeight(levels: readonly Level[]): number | null {
  const bulbs = levels.flatMap(level => {
    const air = moistureOf(level);
    return air ? [[level.z, wetBulb(air.temp, air.dew, pressureAt(level.z))] as const] : [];
  });
  return lastFall(bulbs, R.snow);
}
/** Rain falls from a layer with at least this cover, from at least this height above the ground, and without a cloud in the forecast from this height, m. */
const SOURCE = { cover: 0.4, min: 150, fallback: 1500 };
export function precipitationOf(
  hour: Hour,
  levels: readonly Level[],
  {
    decks,
    thermalCloud,
    warmNose
  }: { readonly decks: readonly Deck[]; readonly thermalCloud: ThermalCloud | null; readonly warmNose: Band | null }
): Precipitation | null {
  const { rain, ground, lift } = hour;
  if (!isWet(rain)) return null;
  const kind = kindOf(hour, warmNose);
  const layer = decks.find(({ cover, level }) => cover > SOURCE.cover && level !== 'high');
  const from = Math.min(thermalCloud?.lo ?? Infinity, layer?.lo ?? Infinity, lift.base ?? Infinity);
  return {
    rate: rain,
    kind,
    melts: kind === 'rain' || kind === 'sleet' ? meltingHeight(levels) : null,
    from: Number.isFinite(from) ? Math.max(from, ground + SOURCE.min) : ground + SOURCE.fallback
  };
}
