/** Reads the values of one hour: inversions, clouds, rain, wave and lift. Thresholds are in rules.ts, formulas in air.ts. */
import { cloudRh } from '../air.ts';
import { perObject } from '../cache.ts';
import { mixedFor } from '../climb.ts';
import type { Hour, Level } from '../hour.ts';
import { clamp } from '../math.ts';
import { isCeiling, rises, RULES as R } from '../rules.ts';
import { cumulusOf, decksOf, thermalCloudOf, withLenses } from './clouds.ts';
import { column, moistureOf } from './column.ts';
import type { Air, Band, Deck, ThermalCloud } from './model.ts';
import { icingOf, inversionsOf, shearOf, waveAndSink } from './motion.ts';
import { freezingHeight, lowCloudsOf, precipitationOf, warmNoseOf } from './water.ts';

export { areOneCloud, isTower } from './clouds.ts';
export { airAt, isSparseWind, jump, strongestWind, windAt } from './column.ts';
export { groundAir, isInAir } from './ground.ts';
export type { FullWind, WindColumn } from './column.ts';
export type { Air, Band, Deck, Inversion, Lift, Precipitation, ThermalCloud } from './model.ts';

/** Cumulus are part of a layer that starts at most this far above their base and reaches at least this far above it, m. */
const ABSORBED = { lo: 250, hi: 300 };
/** Whether the cumulus have spread into a closed layer. */
const isAbsorbed = (heap: ThermalCloud, decks: readonly Deck[]): boolean =>
  heap.kind !== 'tower' &&
  decks.some(({ cover, lo, hi }) => cover >= R.coverFull && lo <= heap.lo + ABSORBED.lo && hi > heap.lo + ABSORBED.hi);
/** Least distance between a layer and the cumulus, m. */
const MIN_GAP = 100;
/** A broken layer at the height of the cumulus is the cumulus, and all layers within a storm cloud are the storm cloud. One that starts lower is not. */
const isSeparate = (heap: ThermalCloud, { lo, cover }: Deck): boolean =>
  lo < heap.lo - MIN_GAP ||
  lo > heap.hi + (heap.kind === 'tower' ? 0 : MIN_GAP) ||
  (heap.kind !== 'tower' && cover >= R.coverFull);

/** The levels show high cloud themselves if they reach this far into it, m. */
const REACH = 1000;
/** Without a field for high cloud the total cover counts as high cloud: from this cover on, with less low cloud than this, and above air drier than this. */
const HIGH_CLOUD = { all: 0.35, low: 0.25, humidity: 0.78 };
/** High cloud above the levels of the model. */
function highCloudOf({ ground, bands, cover }: Hour, levels: readonly Level[], decks: readonly Deck[]): number {
  const reach = levels.at(-1)?.z ?? ground;
  if (decks.some(({ level }) => level === 'high') && reach > bands.mid + REACH) return 0;
  if (cover.high !== null) return clamp(cover.high);
  /* without a field for high cloud the cover is high cloud only if no humid layer below explains it */
  const hidden = levels.some(level => {
    const air = level.z < bands.mid ? moistureOf(level) : null;
    return air !== null && cloudRh(air.temp, air.dew) >= HIGH_CLOUD.humidity;
  });
  const all = cover.all ?? 0;
  return all >= HIGH_CLOUD.all && (cover.low ?? 1) < HIGH_CLOUD.low && !hidden ? clamp(all) : 0;
}

function lowestBase(decks: readonly Deck[], cumulus: number | null): number | null {
  const layers = decks.filter(({ cover, level, isLens }) => cover > R.coverFew && level !== 'high' && !isLens);
  const bases = [...layers.map(({ lo }) => lo), ...(cumulus === null ? [] : [cumulus])];
  return bases.length ? Math.min(...bases) : null;
}
type Cloud = Pick<Air, 'fog' | 'layers' | 'cumulus' | 'highCloud'>;
type Unplaced = Air['unplaced'];
/** Whether the thermals reach the base of their cumulus. If not, its height is not that of the cloud that the forecast tells. */
const isReached = ({ thermals, top, base }: Hour['lift']): boolean =>
  thermals === undefined || base === null || Math.max(thermals, top ?? thermals) >= base - R.cumulusReach;
/** Cloud in the cover of the model that none of the known clouds explains. */
function unexplained({ cover, bands, lift }: Hour, isHumidityKnown: boolean, cloud: Cloud): Unplaced {
  const { fog, layers, cumulus, highCloud } = cloud;
  const known = [
    ...(fog === null ? [] : [{ lo: -Infinity, hi: fog }]),
    ...layers.filter(deck => deck.cover > R.coverFew)
  ];
  /* without the humidity of the levels, which would show other clouds, the cumulus explain at most a broken sky */
  const isCumulus = (share: number, below: number): boolean =>
    cumulus !== null && cumulus < below && isReached(lift) && (isHumidityKnown || !isCeiling(share));
  const unplaced = (share: number | null, from: number, to: number, canBeHigh = false): Unplaced => {
    if (share === null || share <= R.coverFew || isCumulus(share, to)) return [];
    return known.some(({ lo, hi }) => lo < to && hi > from) ? [] : [{ cover: share, from, canBeHigh }];
  };
  if (cover.low === null) return unplaced(cover.all, -Infinity, Infinity, true);
  const low = unplaced(cover.low, -Infinity, bands.low);
  if (cover.mid !== null) return [...low, ...unplaced(cover.mid, bands.low, bands.mid)];
  /* the total cover is middle cloud unless the low cloud explains it, or dry air shows that it is high */
  const isExplained = (cover.all ?? 0) <= cover.low + R.coverFew || (isHumidityKnown && highCloud > 0);
  return isExplained ? low : [...low, ...unplaced(cover.all, bands.low, Infinity, true)];
}
function unplacedOf(hour: Hour, cloud: Cloud): Unplaced {
  const isHumidityKnown = hour.levels.some(({ dew }) => dew !== null);
  /* the base of spreading cumulus can be lower than the condensation level of the surface. Only the humidity of the levels tells. */
  const isBaseSure = hour.lift.clouds !== 'spread' || isHumidityKnown;
  const lower = isBaseSure ? [] : [{ cover: R.coverBroken, from: -Infinity, canBeHigh: false }];
  return [...lower, ...unexplained(hour, isHumidityKnown, cloud)];
}

/** A layer closer to the ground than this is fog and does not limit the lift, m. */
const LOW_LAYER = 150;
/** Lift is torn if the shear is this many times the threshold, or if it covers this share of the lift, unless the forecast tells it. */
const TORN = { times: 1.6, share: 0.45 };
/** Usable lift. It ends below a closed cloud layer. */
function liftOf(hour: Hour, decks: readonly Deck[], shear: readonly Band[]): Air['lift'] {
  const { ground, storm, lift } = hour;
  const { top, climb, isGiven } = lift;
  if (top === null || !climb || climb < 0 || !(isGiven ?? (rises(climb) && (storm ?? 0) < R.stormOver))) return null;
  const bases = decks
    .filter(({ cover, lo }) => !isGiven && isCeiling(cover) && lo > ground + LOW_LAYER)
    .map(({ lo }) => lo);
  return {
    top: Math.min(top, ...bases),
    climb,
    mixed: lift.mixed ?? mixedFor(top, ground, climb),
    torn:
      lift.torn ??
      shear.some(({ lo, hi, value }) => value >= R.shear * TORN.times || hi - lo > TORN.share * (top - ground))
  };
}

const MIN_PROFILE_LEVELS = 3;
function missingFrom({ u, v, gust, cover, rain, storm, levels, lift }: Hour): Air['missing'] {
  const absent = {
    wind: u === null || v === null,
    gust: gust === null,
    cloud: cover.all === null,
    rain: rain === null,
    storm: storm === null,
    levels: levels.length < MIN_PROFILE_LEVELS,
    lift: lift.climb === null
  };
  return new Set((Object.keys(absent) as (keyof typeof absent)[]).filter(input => absent[input]));
}

/** Inversions are searched up to this height above the mixed air, which is assumed to be at least this deep, m. */
const INVERSIONS = { over: 2500, mixed: 600 };
function airOf(hour: Hour): Air {
  const { ground, lift, sight, storm } = hour;
  const levels = column(hour);
  const mixed = lift.top !== null && rises(lift.climb) ? lift.top : ground;
  const { fog, layers, decks: all } = lowCloudsOf(hour, levels, decksOf(hour, levels, mixed));
  const thermal = thermalCloudOf(hour, levels, all);
  const thermalCloud = thermal && isAbsorbed(thermal, all) ? null : thermal;
  const { wave, sink } = waveAndSink(hour, levels, mixed);
  const decks = withLenses(thermalCloud ? all.filter(deck => isSeparate(thermalCloud, deck)) : all, wave);
  const shear = shearOf(hour, levels, mixed);
  const cumulus = cumulusOf(hour);
  const highCloud = highCloudOf(hour, levels, decks);
  return {
    hour,
    inversions: inversionsOf(levels, ground, Math.max(mixed, ground + INVERSIONS.mixed) + INVERSIONS.over),
    decks,
    layers,
    thermalCloud,
    cumulus,
    cloudBase: lowestBase(decks, cumulus),
    fog,
    unplaced: unplacedOf(hour, { fog, layers, cumulus, highCloud }),
    highCloud,
    freezingLevel: freezingHeight(levels, ground),
    precipitation: precipitationOf(hour, levels, { decks, thermalCloud, warmNose: warmNoseOf(levels, ground) }),
    storm,
    wave,
    sink,
    shear,
    icing: icingOf(levels, decks, thermalCloud),
    lift: liftOf(hour, decks, shear),
    haze: sight === null ? 0 : clamp(1 - sight / R.haze),
    missing: missingFrom(hour)
  };
}
// An arrival changes the clock, but not the measured column, clouds or hazards.
const originals = new WeakMap<Hour, Hour>();
export const weatherOf = (hour: Hour): Hour => originals.get(hour) ?? hour;
export function atTime(base: Hour, at: number, hour: number): Hour {
  if (base.at === at && base.hour === hour) return base;
  const sample = { ...base, at, hour };
  originals.set(sample, weatherOf(base));
  return sample;
}
/** Read each immutable forecast once. Daylight is evaluated separately at the actual arrival. */
export const read = perObject((hour: Hour): Air => {
  const base = originals.get(hour);
  return base ? { ...read(base), hour } : airOf(hour);
});
/** Assumed base of a storm cloud that the forecast does not have, and least height of its top, above the ground, m. */
const STORM_CLOUD = { base: 1500, top: 6000 };
/** The cloud of a storm: the one above the thermals, or else the one that it rains from. */
export const stormCloud = ({ thermalCloud, precipitation, hour: { ground } }: Air): Pick<Band, 'lo' | 'hi'> => ({
  lo: thermalCloud?.lo ?? precipitation?.from ?? ground + STORM_CLOUD.base,
  hi: Math.max(thermalCloud?.hi ?? 0, ground + STORM_CLOUD.top)
});
