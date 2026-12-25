/** Cloud layers, and the clouds of thermals. */
import { at, cloudRh } from '../air.ts';
import type { Hour, Level } from '../hour.ts';
import { clamp } from '../math.ts';
import { isStormy, RULES as R } from '../rules.ts';
import { bandsOver } from './column.ts';
import type { Band, Deck, Heap } from './model.ts';

/** A cloud with its top at this height consists of ice. */
const icy = (levels: readonly Level[], top: number): boolean => (at(levels, 'temp', top) ?? 0) <= R.glaciated;
const isDeep = ({ lo, hi }: Band): boolean => hi - lo > R.stormDepth;
const hasEnergy = ({ storm, cape }: Hour): boolean => isStormy(storm) || (cape ?? 0) >= R.stormCape;

/** Least depth of a part of a layer, m. */
const THIN = 15;
type Part = Deck & { readonly saturated: boolean };
/** A deep layer can be in more than one height band of the model. Each part gets the cover of its own band. */
function partsOf(hour: Hour, levels: readonly Level[], band: Band, saturated: boolean): Part[] {
  const { bands, cover: given } = hour;
  const borders = [
    { level: 'low', top: bands.low },
    { level: 'mid', top: bands.mid },
    { level: 'high', top: Infinity }
  ] as const;
  const parts: Part[] = [];
  let { lo } = band;
  for (const { top } of borders) {
    const hi = Math.min(band.hi, top);
    if (hi <= lo + THIN) continue;
    const { level } = borders.find(({ top: end }) => (lo + hi) / 2 < end)!;
    const cover = given[level] ?? (saturated ? given.all : null);
    if (cover !== null && cover > R.coverMin)
      parts.push({ lo, hi, k: cover, cover, guess: given[level] === null, level, saturated, ice: icy(levels, hi) });
    lo = hi;
  }
  return parts;
}
/** Two parts at most this far apart, m, and with the same cover are one layer. */
const ALIKE = { gap: 60, cover: 0.2 };
/** Joins the parts of a layer that a height band has split. */
function joined(parts: readonly Deck[]): Deck[] {
  const out: Deck[] = [];
  for (const part of parts) {
    const below = out.at(-1);
    if (below && part.lo - below.hi < ALIKE.gap && Math.abs(part.cover - below.cover) < ALIKE.cover)
      out[out.length - 1] = {
        ...below,
        hi: part.hi,
        cover: Math.max(below.cover, part.cover),
        k: Math.max(below.k, part.k),
        ice: part.ice && below.ice,
        guess: below.guess && part.guess
      };
    else out.push(part);
  }
  return out;
}
/** The mixed air is humid up to this height above its top, m. */
const DAMP_TOP = 150;
/** Saturated layers, and humid ones that do not saturate but still have broken cloud. `mixed` is the top of the mixed air. */
export function decksOf(hour: Hour, levels: readonly Level[], mixed: number): Deck[] {
  const humidity = (z: number) => {
    const temp = at(levels, 'temp', z);
    const dew = at(levels, 'dew', z);
    return temp === null || dew === null ? null : cloudRh(temp, Math.min(temp, dew));
  };
  const solid = bandsOver(levels, humidity, R.cloudEdge).filter(({ k }) => k >= R.cloudFull);
  const damp = bandsOver(levels, humidity, R.cloudRh).filter(({ k }) => k < R.cloudFull);
  const parts = [
    ...solid.flatMap(band => partsOf(hour, levels, band, true)),
    ...damp.flatMap(band => partsOf(hour, levels, band, false))
  ].sort((a, b) => a.lo - b.lo);
  /* the humid top of the mixed air is not a cloud, and neither is humid air beside a real layer in the same band */
  const top = Math.max(mixed, hour.lift.base ?? 0) + DAMP_TOP;
  const beside = ({ level }: Part) => parts.some(part => part.saturated && part.level === level);
  const real = parts.filter(part => part.saturated || (part.hi > top && !beside(part)));
  return joined(real.map(({ saturated: _, ...deck }) => deck));
}

/** Cover of thermal clouds: at least the first value if they spread; otherwise the cover of the model, or a share that grows with their depth, m. */
const COVER = { spread: 0.72, said: 0.08, flat: 0.22, full: 3200, least: 0.1, most: 0.86 };
function heapCover({ lift, cover }: Hour, depth: number): number {
  const low = cover.low ?? cover.all;
  if (lift.clouds === 'spread') return clamp(Math.max(low ?? 0, COVER.spread));
  const share = low !== null && low >= COVER.said ? low : COVER.flat + depth / COVER.full;
  return clamp(share, COVER.least, COVER.most);
}
function heapKind(clouds: Hour['lift']['clouds'], storm: boolean, depth: number): Heap['kind'] {
  if (storm || depth > R.towerDepth) return 'tower';
  return clouds === 'spread' ? 'spread' : 'cumulus';
}
/** Height range for the base of a storm cloud, and least height for the base of a cumulus above the ground, m. */
const BASE = { storm: 300, stormMost: 3000, least: 150 };
/** Least drawn depth of a cumulus. It belongs to a layer that starts at most this far above its base or ends at most this far below it, m. */
const HEAP = { least: 80, over: 180, under: 80 };
/** The clouds above the thermals, or a storm cloud without thermals. */
export function heapOf(hour: Hour, levels: readonly Level[], decks: readonly Deck[]): Heap | null {
  const { base, cloudTop, clouds, climb } = hour.lift;
  const deep = decks.find(deck => isDeep(deck) && deck.lo < hour.ground + BASE.stormMost);
  if (deep && hasEnergy(hour))
    return {
      lo: Math.max(deep.lo, hour.ground + BASE.storm),
      hi: deep.hi,
      k: 1,
      cover: 1,
      kind: 'tower',
      ice: icy(levels, deep.hi),
      suck: true
    };
  if (!clouds || clouds === 'none' || base === null) return null;
  if ((climb ?? 0) < R.climbCloud || base - hour.ground < BASE.least) return null;
  const inside = decks.find(({ lo, hi }) => lo <= base + HEAP.over && hi >= base - HEAP.under);
  const storm = isStormy(hour.storm) || (!!inside && isDeep(inside) && hasEnergy(hour));
  const top = Math.max(cloudTop ?? base, storm && inside ? inside.hi : base);
  const depth = top - base;
  const cover = heapCover(hour, depth);
  const hi = Math.max(top, base + HEAP.least);
  return {
    lo: base,
    hi,
    k: cover,
    cover,
    kind: heapKind(clouds, storm, depth),
    ice: icy(levels, hi),
    suck: depth >= R.suckDepth && (climb ?? 0) >= R.suckClimb
  };
}
