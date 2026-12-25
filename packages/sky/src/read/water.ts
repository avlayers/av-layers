/** Fog, where it freezes, and what falls. */
import { liquidRh, pressureAt, wetBulb } from '../air.ts';
import type { Hour, Level } from '../hour.ts';
import { RULES as R } from '../rules.ts';
import { damp } from './column.ts';
import type { Band, Deck, Heap, Wet } from './model.ts';

/** Top of the air that is saturated from the ground up, or null if the ground is not. */
function saturatedTop(levels: readonly Level[]): number | null {
  let top: number | null = null;
  for (const level of levels) {
    const air = damp(level);
    if (!air) continue;
    if (liquidRh(air.temp, air.dew) < 0.95) break;
    top = level.z;
  }
  return top;
}
interface Ground {
  /** Top of the fog, or null. */
  readonly fog: number | null;
  /** Every layer that is cloud, those on the ground too. */
  readonly layers: readonly Deck[];
  /** The layers to draw: fog is drawn as fog, and only what lies well above it as a layer of its own. */
  readonly decks: readonly Deck[];
}
/** Fog without a top in the profile is drawn this high, m. A layer of its own ends this far above fog, and begins this far above it. */
const THIN_FOG = 120;
const OVER_FOG = { ends: 400, begins: 200 };
export function groundOf(hour: Hour, levels: readonly Level[], found: readonly Deck[]): Ground {
  const { ground, cover, sight } = hour;
  const top = saturatedTop(levels);
  const deep = top === null ? 0 : top - ground;
  const foggy = top !== null && deep >= 90 && deep <= R.fogDeep && (cover.low ?? cover.all ?? 1) > 0.5;
  const isOnGround = ({ lo }: Deck): boolean => lo - ground < R.fogBase;
  const isDeep = ({ hi }: Deck): boolean => hi - ground > R.fogDeep;
  /* damp air on the ground under a sky that is mostly clear is a morning, not a cloud */
  const isCloud = (deck: Deck): boolean => !isOnGround(deck) || foggy || isDeep(deck) || deck.cover > R.coverBroken;
  /* cloud with rain in it hangs a little over the ground */
  const hung = (deck: Deck): Deck =>
    isOnGround(deck) && isDeep(deck) && !foggy ? { ...deck, lo: ground + R.lowBase } : deck;
  const layers = found.filter(isCloud).map(hung);
  const besideFog = (deck: Deck): Deck[] => {
    if (!foggy || !isOnGround(deck)) return [deck];
    return deck.hi > top + OVER_FOG.ends ? [{ ...deck, lo: top + OVER_FOG.begins }] : [];
  };
  const thin = sight !== null && sight < R.fogSight ? ground + THIN_FOG : null;
  return { fog: foggy ? top : thin, layers, decks: layers.flatMap(besideFog) };
}

type Warm = Level & { readonly temp: number };
const measured = (levels: readonly Level[]): Warm[] =>
  levels.filter((level): level is Warm => level.temp !== null && Number.isFinite(level.temp));
/** Highest point where the air passes 0 °C, or the ground if it is freezing all the way up. */
export function freezingHeight(all: readonly Level[], ground: number): number | null {
  const levels = measured(all);
  const i = levels.findLastIndex((level, n) => n > 0 && levels[n - 1].temp > 0 && level.temp <= 0);
  if (i > 0) {
    const below = levels[i - 1];
    const above = levels[i];
    return below.z + ((above.z - below.z) * below.temp) / (below.temp - above.temp);
  }
  return levels.length && levels[0].temp <= 0 ? ground : null;
}
/** A warm layer over freezing ground. */
export function warmNose(all: readonly Level[], ground: number): Band | null {
  const levels = measured(all);
  const floor = levels.find(({ temp, z }) => temp <= -0.5 && z < ground + 1500);
  const warm = floor ? levels.filter(({ temp, z }) => z > floor.z && z <= floor.z + 3500 && temp > 0.5) : [];
  if (!warm.length) return null;
  return { lo: warm[0].z, hi: warm.at(-1)!.z, k: Math.max(...warm.map(({ temp }) => temp)) };
}

/** Snow, rain or ice, from the wet-bulb temperature at the ground. */
function kindOf(hour: Hour, nose: Band | null): Wet['kind'] {
  const { temp, dew, pressure, ground } = hour;
  if (temp === null) return 'rain';
  if (nose && temp <= 0.5) return 'glaze';
  const bulb = wetBulb(temp, dew === null ? temp - 1 : Math.min(temp, dew), pressure ?? pressureAt(ground));
  if (bulb <= R.snow) return nose ? 'sleet' : 'snow';
  return bulb <= R.sleet ? 'sleet' : 'rain';
}
/** Height where falling snow melts. */
function meltingHeight(levels: readonly Level[]): number | null {
  let below: { readonly z: number; readonly bulb: number } | null = null;
  for (const level of levels) {
    const air = damp(level);
    if (!air) continue;
    const bulb = wetBulb(air.temp, air.dew, pressureAt(level.z));
    if (below && below.bulb > R.snow && bulb <= R.snow)
      return below.z + ((level.z - below.z) * (below.bulb - R.snow)) / (below.bulb - bulb || 1);
    below = { z: level.z, bulb };
  }
  return null;
}
export function wetOf(
  hour: Hour,
  levels: readonly Level[],
  { decks, heap, nose }: { readonly decks: readonly Deck[]; readonly heap: Heap | null; readonly nose: Band | null }
): Wet | null {
  const { rain, ground, lift } = hour;
  if (rain === null || rain < R.rainMin) return null;
  const kind = kindOf(hour, nose);
  const layer = decks.find(({ cover, level }) => cover > 0.4 && level !== 'high');
  const from = Math.min(heap?.lo ?? Infinity, layer?.lo ?? Infinity, lift.base ?? Infinity);
  return {
    rate: rain,
    kind,
    heavy: rain >= R.rainHard,
    melts: kind === 'rain' || kind === 'sleet' ? meltingHeight(levels) : null,
    from: Number.isFinite(from) ? Math.max(from, ground + 150) : ground + 1500
  };
}
