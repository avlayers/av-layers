/** Reads the values of one hour: inversions, clouds, rain, wave and lift. Thresholds are in rules.ts, formulas in air.ts. */
import { cloudRh } from '../air.ts';
import type { Hour, Level } from '../hour.ts';
import { clamp } from '../math.ts';
import { rises, RULES as R } from '../rules.ts';
import { decksOf, thermalCloudOf } from './clouds.ts';
import { column, moistureOf } from './column.ts';
import type { Air, Band, Deck, ThermalCloud } from './model.ts';
import { icingOf, inversionsOf, shearOf, waveAndSink } from './motion.ts';
import { freezingHeight, lowCloudsOf, precipitationOf, warmNoseOf } from './water.ts';

export { airAt, jump, strongestWind, windAt } from './column.ts';
export type { Air, Band, Deck, Inversion, Lift, Precipitation, ThermalCloud } from './model.ts';

/** Cumulus are part of a layer that starts at most this far above their base and reaches at least this far above it, m. */
const ABSORBED = { lo: 250, hi: 300 };
/** Whether the cumulus have spread into a closed layer. */
const isAbsorbed = (heap: ThermalCloud, decks: readonly Deck[]): boolean =>
  heap.kind !== 'tower' &&
  decks.some(({ cover, lo, hi }) => cover >= R.coverFull && lo <= heap.lo + ABSORBED.lo && hi > heap.lo + ABSORBED.hi);
/** Least distance between a layer and the cumulus, m. */
const MIN_GAP = 100;
/** A broken layer at the height of the cumulus is the cumulus, and all layers within a storm cloud are the storm cloud. */
const isSeparate = (heap: ThermalCloud, { lo, hi, cover }: Deck): boolean =>
  hi < heap.lo - MIN_GAP ||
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

type Cloud = Pick<Air, 'fog' | 'layers' | 'cumulus'>;
function unplacedOf({ cover, bands, levels }: Hour, { fog, layers, cumulus }: Cloud): Air['unplaced'] {
  const known = [
    ...(fog === null ? [] : [{ lo: -Infinity, hi: fog }]),
    ...layers.filter(deck => deck.cover > R.coverFew)
  ];
  /* without the humidity of the levels, which would show other clouds, the cumulus explain at most a broken sky */
  const isHumidityKnown = levels.some(({ dew }) => dew !== null);
  const isCumulus = (share: number, below: number): boolean =>
    cumulus !== null && cumulus < below && (isHumidityKnown || share <= R.coverBroken);
  type Unplaced = Air['unplaced'][number];
  const unplaced = (band: Unplaced['band'], share: number | null, from: number, to: number): Air['unplaced'] => {
    if (share === null || share <= R.coverFew || isCumulus(share, to)) return [];
    return known.some(({ lo, hi }) => lo < to && hi > from) ? [] : [{ band, cover: share }];
  };
  if (cover.low === null) return unplaced('any', cover.all, -Infinity, Infinity);
  return [...unplaced('low', cover.low, -Infinity, bands.low), ...unplaced('mid', cover.mid, bands.low, bands.mid)];
}

/** A layer closer to the ground than this is fog and does not limit the lift, m. */
const LOW_LAYER = 150;
/** Lift is torn if the shear is this many times the threshold, or if it covers this share of the lift. */
const TORN = { times: 1.6, share: 0.45 };
/** Usable lift. It ends below a closed cloud layer. */
function liftOf(hour: Hour, decks: readonly Deck[], shear: readonly Band[], clouds: boolean): Air['lift'] {
  const { ground, storm, lift } = hour;
  const { top, climb } = lift;
  if (top === null || !rises(climb) || (storm ?? 0) >= R.stormOver) return null;
  const bases = decks.filter(({ cover, lo }) => cover >= R.coverBroken && lo > ground + LOW_LAYER).map(({ lo }) => lo);
  return {
    top: Math.min(top, ...bases),
    climb,
    blue: !clouds,
    torn: shear.some(({ lo, hi, value }) => value >= R.shear * TORN.times || hi - lo > TORN.share * (top - ground))
  };
}

function missingFrom({ u, v, gust, cover, rain, storm, levels, lift }: Hour): Air['missing'] {
  const absent = {
    wind: u === null || v === null,
    gust: gust === null,
    cloud: cover.all === null,
    rain: rain === null,
    storm: storm === null,
    levels: levels.length < 3,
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
  const decks = thermalCloud ? all.filter(deck => isSeparate(thermalCloud, deck)) : all;
  const warmNose = warmNoseOf(levels, ground);
  const shear = shearOf(hour, levels, mixed);
  const cumulus = lift.clouds === 'cumulus' || lift.clouds === 'spread' ? lift.base : null;
  return {
    hour,
    inversions: inversionsOf(levels, ground, Math.max(mixed, ground + INVERSIONS.mixed) + INVERSIONS.over),
    decks,
    layers,
    thermalCloud,
    cumulus,
    fog,
    unplaced: unplacedOf(hour, { fog, layers, cumulus }),
    highCloud: highCloudOf(hour, levels, decks),
    freezingLevel: freezingHeight(levels, ground),
    warmNose,
    precipitation: precipitationOf(hour, levels, { decks, thermalCloud, warmNose }),
    storm,
    ...waveAndSink(hour, levels, mixed),
    shear,
    icing: icingOf(levels, decks, thermalCloud),
    lift: liftOf(hour, decks, shear, thermal !== null),
    haze: sight === null ? 0 : clamp(1 - sight / R.haze),
    missing: missingFrom(hour)
  };
}
const cache = new WeakMap<Hour, Air>();
/** Reads an hour. The result is cached, because an hour never changes. */
export function read(hour: Hour): Air {
  const air = cache.get(hour) ?? airOf(hour);
  cache.set(hour, air);
  return air;
}
