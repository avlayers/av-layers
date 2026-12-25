/** What the numbers of one hour mean: inversions, clouds, rain, wave, lift. Thresholds are in rules.ts, formulas in air.ts. */
import { cloudRh } from '../air.ts';
import type { Hour, Level } from '../hour.ts';
import { clamp } from '../math.ts';
import { rises, RULES as R } from '../rules.ts';
import { decksOf, heapOf } from './clouds.ts';
import { column, damp } from './column.ts';
import type { Air, Band, Deck, Heap } from './model.ts';
import { icingOf, lidsOf, shearOf, waveAndSink } from './motion.ts';
import { freezingHeight, groundOf, warmNose, wetOf } from './water.ts';

export { airAt, jump, strongestWind, windAt } from './column.ts';
export type { Air, Band, Deck, Lid } from './model.ts';

/** A layer swallows cumulus when it begins no farther above their base than this and reaches this far above it, m. */
const SWALLOWS = { lo: 250, hi: 300 };
/** Cumulus that spread into a closed layer are that layer. */
const swallowed = (heap: Heap, decks: readonly Deck[]): boolean =>
  heap.kind !== 'tower' &&
  decks.some(({ cover, lo, hi }) => cover >= R.coverFull && lo <= heap.lo + SWALLOWS.lo && hi > heap.lo + SWALLOWS.hi);
/** Free air that keeps a layer and the cumulus apart, m. */
const FREE = 100;
/** A broken layer at the height of the cumulus is the cumulus, and everything within a tower is the tower. */
const apart = (heap: Heap, { lo, hi, cover }: Deck): boolean =>
  hi < heap.lo - FREE ||
  lo > heap.hi + (heap.kind === 'tower' ? 0 : FREE) ||
  (heap.kind !== 'tower' && cover >= R.coverFull);

/** The levels show high cloud themselves once they reach this far into it, m. */
const REACH = 1000;
/** Without a field of its own high cloud is the whole cover, from this share on, under less low cloud than this, and over air drier than this. */
const VEIL = { all: 0.35, low: 0.25, humidity: 0.78 };
/** High cloud above the levels the model gives us. */
function veilOf({ ground, bands, cover }: Hour, levels: readonly Level[], decks: readonly Deck[]): number {
  const reach = levels.at(-1)?.z ?? ground;
  if (decks.some(({ level }) => level === 'high') && reach > bands.mid + REACH) return 0;
  if (cover.high !== null) return clamp(cover.high);
  /* without a high-cloud field: call it high cloud only when nothing below is damp enough to hide it */
  const hidden = levels.some(level => {
    const air = level.z < bands.mid ? damp(level) : null;
    return air !== null && cloudRh(air.temp, air.dew) >= VEIL.humidity;
  });
  const all = cover.all ?? 0;
  return all >= VEIL.all && (cover.low ?? 1) < VEIL.low && !hidden ? clamp(all) : 0;
}

type Cloud = Pick<Air, 'fog' | 'layers' | 'cumulus'>;
function unplacedOf({ cover, bands }: Hour, { fog, layers, cumulus }: Cloud): Air['unplaced'] {
  const known = [
    ...(fog === null ? [] : [{ lo: -Infinity, hi: fog }]),
    ...layers.filter(deck => deck.cover > R.coverFew),
    ...(cumulus === null ? [] : [{ lo: cumulus, hi: Infinity }])
  ];
  const isUnplaced = (share: number | null, from: number, to: number): boolean =>
    (share ?? 0) > R.coverBroken && !known.some(({ lo, hi }) => lo < to && hi > from);
  if (cover.low === null) return isUnplaced(cover.all, -Infinity, Infinity) ? ['low'] : [];
  const found = { low: isUnplaced(cover.low, -Infinity, bands.low), mid: isUnplaced(cover.mid, bands.low, bands.mid) };
  return (['low', 'mid'] as const).filter(band => found[band]);
}

/** A layer closer to the ground than this does not end the lift, m: it is fog, or gone by the time there is lift. */
const LOW_LAYER = 150;
/** Shear tears lift where it is this many times the least shear, or runs through this share of the lift. */
const TEARS = { times: 1.6, share: 0.45 };
/** Lift you can use. Nobody climbs into a closed layer, so it ends under one. */
function liftOf(hour: Hour, decks: readonly Deck[], shear: readonly Band[], clouds: boolean): Air['lift'] {
  const { ground, storm, lift } = hour;
  const { top, climb } = lift;
  if (top === null || !rises(climb) || (storm ?? 0) >= R.stormOver) return null;
  const lids = decks.filter(({ cover, lo }) => cover >= R.coverBroken && lo > ground + LOW_LAYER).map(({ lo }) => lo);
  return {
    top: Math.min(top, ...lids),
    climb,
    blue: !clouds,
    torn: shear.some(({ lo, hi, k }) => k >= R.shear * TEARS.times || hi - lo > TEARS.share * (top - ground))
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

/** Lids are looked for up to this far above the mixed air, taken as at least this deep, m. */
const LIDS = { over: 2500, mixed: 600 };
function readAfresh(hour: Hour): Air {
  const { ground, lift, sight, storm } = hour;
  const levels = column(hour);
  const mixed = lift.top !== null && rises(lift.climb) ? lift.top : ground;
  const { fog, layers, decks: all } = groundOf(hour, levels, decksOf(hour, levels, mixed));
  const thermal = heapOf(hour, levels, all);
  const heap = thermal && swallowed(thermal, all) ? null : thermal;
  const decks = heap ? all.filter(deck => apart(heap, deck)) : all;
  const nose = warmNose(levels, ground);
  const shear = shearOf(hour, levels, mixed);
  const cumulus = lift.clouds === 'cumulus' || lift.clouds === 'spread' ? lift.base : null;
  return {
    hour,
    lids: lidsOf(levels, ground, Math.max(mixed, ground + LIDS.mixed) + LIDS.over),
    decks,
    layers,
    heap,
    cumulus,
    fog,
    unplaced: unplacedOf(hour, { fog, layers, cumulus }),
    veil: veilOf(hour, levels, decks),
    freeze: freezingHeight(levels, ground),
    nose,
    wet: wetOf(hour, levels, { decks, heap, nose }),
    storm,
    ...waveAndSink(hour, levels, mixed),
    shear,
    icing: icingOf(levels, decks, heap),
    lift: liftOf(hour, decks, shear, thermal !== null),
    haze: sight === null ? 0 : clamp(1 - sight / R.haze),
    missing: missingFrom(hour)
  };
}
const airs = new WeakMap<Hour, Air>();
/** Everything one hour of air has to say. An hour never changes, so it is read once. */
export function read(hour: Hour): Air {
  const air = airs.get(hour) ?? readAfresh(hour);
  airs.set(hour, air);
  return air;
}
