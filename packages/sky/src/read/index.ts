/**
 * Reads one hour of numbers the way a forecaster would: where is the lid, which clouds, does it snow, is there wave.
 * Pure functions. Thresholds live in rules.ts, formulas in air.ts, drawing somewhere else entirely.
 */
import { cloudRh } from '../air.ts';
import type { Hour, Level } from '../hour.ts';
import { clamp } from '../math.ts';
import { RULES as R } from '../rules.ts';
import { decksOf, heapOf } from './clouds.ts';
import { column, damp } from './column.ts';
import type { Air, Band, Deck, Heap } from './model.ts';
import { icingOf, lidsOf, shearOf, waveAndSink } from './motion.ts';
import { freezingHeight, groundOf, warmNose, wetOf } from './water.ts';

export { airAt, jump, strongestWind, windAt } from './column.ts';
export type { Air, Band, Deck } from './model.ts';

/** Cumulus that spread into a closed layer are that layer. */
const swallowed = (heap: Heap, decks: readonly Deck[]): boolean =>
  heap.kind !== 'tower' &&
  decks.some(({ cover, lo, hi }) => cover >= R.coverFull && lo <= heap.lo + 250 && hi > heap.lo + 300);
/** A broken layer at the height of the cumulus is the cumulus, and everything within a tower is the tower. */
const apart = (heap: Heap, { lo, hi, cover }: Deck): boolean =>
  hi < heap.lo - 100 ||
  lo > heap.hi + (heap.kind === 'tower' ? 0 : 100) ||
  (heap.kind !== 'tower' && cover >= R.coverFull);

/** High cloud above the levels the model gives us. */
function veilOf({ ground, bands, cover }: Hour, levels: readonly Level[], decks: readonly Deck[]): number {
  const reach = levels.at(-1)?.z ?? ground;
  if (decks.some(({ level }) => level === 'high') && reach > bands.mid + 1000) return 0;
  if (cover.high !== null) return clamp(cover.high);
  /* without a high-cloud field: call it high cloud only when nothing below is damp enough to hide it */
  const hidden = levels.some(level => {
    const air = level.z < bands.mid ? damp(level) : null;
    return air !== null && cloudRh(air.temp, air.dew) >= 0.78;
  });
  const all = cover.all ?? 0;
  return all >= 0.35 && (cover.low ?? 1) < 0.25 && !hidden ? clamp(all) : 0;
}

/** Lift you can use. Nobody climbs into a closed layer, so it ends under one. */
function liftOf(hour: Hour, decks: readonly Deck[], shear: readonly Band[], clouds: boolean): Air['lift'] {
  const { ground, storm, lift } = hour;
  const { top, climb } = lift;
  if (top === null || climb === null || climb < R.climbMin || (storm ?? 0) >= 3) return null;
  const lids = decks.filter(({ cover, lo }) => cover >= R.coverBroken && lo > ground + 150).map(({ lo }) => lo);
  return {
    top: Math.min(top, ...lids),
    climb,
    blue: !clouds,
    torn: shear.some(({ lo, hi, k }) => k >= R.shear * 1.6 || hi - lo > 0.45 * (top - ground))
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

/** Everything one hour of air has to say. */
export function read(hour: Hour): Air {
  const { ground, lift, sight, storm } = hour;
  const levels = column(hour);
  const mixed = lift.top !== null && (lift.climb ?? 0) >= R.climbMin ? lift.top : ground;
  const { fog, layers, decks: all } = groundOf(hour, levels, decksOf(hour, levels, mixed));
  const thermal = heapOf(hour, levels, all);
  const heap = thermal && swallowed(thermal, all) ? null : thermal;
  const decks = heap ? all.filter(deck => apart(heap, deck)) : all;
  const nose = warmNose(levels, ground);
  const shear = shearOf(hour, levels, mixed);
  return {
    hour,
    lids: lidsOf(levels, ground, Math.max(mixed, ground + 600) + 2500),
    decks,
    layers,
    heap,
    cumulus: lift.clouds === 'cumulus' || lift.clouds === 'spread' ? lift.base : null,
    fog,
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
