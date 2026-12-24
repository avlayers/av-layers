/** Layers of cloud, and the clouds that thermals make. */
import { at, cloudRh } from '../air.ts';
import type { Hour, Level } from '../hour.ts';
import { clamp } from '../math.ts';
import { RULES as R } from '../rules.ts';
import { bandsOver } from './column.ts';
import type { Band, Deck, Heap } from './model.ts';

/** A cloud with its top at this height is made of ice. */
const icy = (levels: readonly Level[], top: number): boolean => (at(levels, 'temp', top) ?? 0) <= R.glaciated;
/** A cloud this deep with energy under it is a storm cloud. */
const isDeep = ({ lo, hi }: Band): boolean => hi - lo > 4500;
const hasEnergy = ({ storm, cape }: Hour): boolean => (storm ?? 0) >= 2 || (cape ?? 0) >= 400;

type Part = Deck & { readonly saturated: boolean };
/** A thick band can reach through more than one height band of the model: each part takes the cover given for its own. */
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
    if (hi <= lo + 15) continue;
    const { level } = borders.find(({ top: end }) => (lo + hi) / 2 < end)!;
    const cover = given[level] ?? (saturated ? given.all : null);
    if (cover !== null && cover > R.coverMin)
      parts.push({ lo, hi, k: cover, cover, guess: given[level] === null, level, saturated, ice: icy(levels, hi) });
    lo = hi;
  }
  return parts;
}
/** Parts of one layer split by a height band and equally full are one layer again. */
function joined(parts: readonly Deck[]): Deck[] {
  const out: Deck[] = [];
  for (const part of parts) {
    const below = out.at(-1);
    if (below && part.lo - below.hi < 60 && Math.abs(part.cover - below.cover) < 0.2)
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
/** Saturated layers, and damp ones that never saturate but still hold broken cloud. `mixed` is the top of the mixed air. */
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
  /* the damp top of the mixed air is not a cloud, and neither is damp air next to a real layer in the same band */
  const top = Math.max(mixed, hour.lift.base ?? 0) + 150;
  const beside = ({ level }: Part) => parts.some(part => part.saturated && part.level === level);
  const real = parts.filter(part => part.saturated || (part.hi > top && !beside(part)));
  return joined(real.map(({ saturated: _, ...deck }) => deck));
}

/** Share of the sky that thermal clouds of this depth cover. */
function heapCover({ lift, cover }: Hour, depth: number): number {
  const low = cover.low ?? cover.all;
  if (lift.clouds === 'spread') return clamp(Math.max(low ?? 0, 0.72));
  return clamp(low !== null && low >= 0.08 ? low : 0.22 + depth / 3200, 0.1, 0.86);
}
function heapKind(clouds: Hour['lift']['clouds'], storm: boolean, depth: number): Heap['kind'] {
  if (storm || depth > 3000) return 'tower';
  return clouds === 'spread' ? 'spread' : 'cumulus';
}
/** The clouds on top of the thermals, or a storm cloud that needs none. */
export function heapOf(hour: Hour, levels: readonly Level[], decks: readonly Deck[]): Heap | null {
  const { base, cloudTop, clouds, climb } = hour.lift;
  const deep = decks.find(deck => isDeep(deck) && deck.lo < hour.ground + 3000);
  if (deep && hasEnergy(hour))
    return {
      lo: Math.max(deep.lo, hour.ground + 300),
      hi: deep.hi,
      k: 1,
      cover: 1,
      kind: 'tower',
      ice: icy(levels, deep.hi),
      suck: true
    };
  if (!clouds || clouds === 'none' || base === null || (climb ?? 0) < 0.2 || base - hour.ground < 150) return null;
  const inside = decks.find(({ lo, hi }) => lo <= base + 180 && hi >= base - 80);
  const storm = (hour.storm ?? 0) >= 2 || (!!inside && isDeep(inside) && hasEnergy(hour));
  const top = Math.max(cloudTop ?? base, storm && inside ? inside.hi : base);
  const depth = top - base;
  const cover = heapCover(hour, depth);
  const hi = Math.max(top, base + 80);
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
