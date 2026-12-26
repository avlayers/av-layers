/** Cloud layers, and the clouds of thermals. */
import { at, cloudRh } from '../air.ts';
import type { Hour, Level } from '../hour.ts';
import { clamp } from '../math.ts';
import { isStormy, RULES as R } from '../rules.ts';
import { bandsOver } from './column.ts';
import type { Band, Deck, ThermalCloud } from './model.ts';

/** A cloud with its top at this height consists of ice. */
const isIce = (levels: readonly Level[], top: number): boolean => (at(levels, 'temp', top) ?? 0) <= R.glaciated;
const isDeep = ({ lo, hi }: Band): boolean => hi - lo > R.stormDepth;
const hasEnergy = ({ storm, cape }: Hour): boolean => isStormy(storm) || (cape ?? 0) >= R.stormCape;

/** Least depth of a part of a layer, m. The levels of the models are farther apart, so a thinner one comes from the interpolation. */
const THIN = 50;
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
      parts.push({
        lo,
        hi,
        value: cover,
        cover,
        isEstimate: given[level] === null,
        level,
        saturated,
        ice: isIce(levels, hi)
      });
    lo = hi;
  }
  return parts;
}
/** Two parts at most this far apart, m, and with the same cover are one layer. The levels of the models are no closer. */
const SAME_LAYER = { gap: 120, cover: 0.2 };
/** Joins the parts of a layer that a height band has split. */
function joined(parts: readonly Deck[]): Deck[] {
  const out: Deck[] = [];
  for (const part of parts) {
    const below = out.at(-1);
    if (below && part.lo - below.hi < SAME_LAYER.gap && Math.abs(part.cover - below.cover) < SAME_LAYER.cover)
      out[out.length - 1] = {
        ...below,
        hi: part.hi,
        cover: Math.max(below.cover, part.cover),
        value: Math.max(below.value, part.value),
        ice: part.ice && below.ice,
        isEstimate: below.isEstimate && part.isEstimate
      };
    else out.push(part);
  }
  return out;
}
/** Least drawn depth of a cumulus. It belongs to a layer that starts at most this far above its base or ends at most this far below it, m. */
const CUMULUS = { min: 80, over: 180, under: 80 };
/** The base of the cumulus of the forecast, null without any. */
export const cumulusOf = ({ lift: { clouds, base } }: Hour): number | null =>
  clouds === 'cumulus' || clouds === 'spread' ? base : null;
/**
 * Up to the base of the cumulus the humidity rises. It has the one at the edge of a saturated layer, and of a humid one, up to this far below
 * that base, m.
 */
const HUMID_BELOW = { saturated: 200, humid: 400 };
/** A broken layer around the base of the cumulus is the cumulus, so it starts there. */
function fromBase({ saturated, ...deck }: Part, base: number | null): Deck {
  if (base === null || deck.cover >= R.coverFull || deck.lo >= base || deck.hi < base - CUMULUS.under) return deck;
  const isMixedAir = deck.lo > base - HUMID_BELOW[saturated ? 'saturated' : 'humid'];
  return isMixedAir ? { ...deck, lo: base, hi: Math.max(deck.hi, base + CUMULUS.min) } : deck;
}
/** The mixed air is humid up to this height above its top, m. */
const HUMID_TOP = 150;
/** Saturated layers, and humid ones that do not saturate but still have broken cloud. `mixed` is the top of the mixed air. */
export function decksOf(hour: Hour, levels: readonly Level[], mixed: number): Deck[] {
  const humidity = (z: number) => {
    const temp = at(levels, 'temp', z);
    const dew = at(levels, 'dew', z);
    return temp === null || dew === null ? null : cloudRh(temp, Math.min(temp, dew));
  };
  const solid = bandsOver(levels, humidity, R.cloudEdge).filter(({ value }) => value >= R.cloudFull);
  const damp = bandsOver(levels, humidity, R.cloudRh).filter(({ value }) => value < R.cloudFull);
  const parts = [
    ...solid.flatMap(band => partsOf(hour, levels, band, true)),
    ...damp.flatMap(band => partsOf(hour, levels, band, false))
  ].sort((a, b) => a.lo - b.lo);
  /* the humid top of the mixed air is not a cloud, and neither is humid air beside a real layer in the same band */
  const top = Math.max(mixed, hour.lift.base ?? 0) + HUMID_TOP;
  const beside = ({ level }: Part) => parts.some(part => part.saturated && part.level === level);
  const real = parts.filter(part => part.saturated || (part.hi > top && !beside(part)));
  return joined(real.map(part => fromBase(part, cumulusOf(hour))));
}

/** Greatest depth of a lens cloud, and its greatest distance from the rising air of the wave, m. */
const LENS = { deepest: 700, beside: 400 };
/** Marks the layers that a wave makes. A closed layer hides the sky, also in a wave. */
export function withLenses(decks: readonly Deck[], wave: readonly Band[]): readonly Deck[] {
  const isIn = ({ lo, hi }: Deck): boolean =>
    wave.some(band => band.lo - LENS.beside < lo && band.hi + LENS.beside > hi);
  const isLens = (deck: Deck): boolean =>
    deck.level !== 'low' && deck.cover < R.coverFull && deck.hi - deck.lo < LENS.deepest && isIn(deck);
  return decks.map(deck => (isLens(deck) ? { ...deck, isLens: true } : deck));
}

/** Cover of thermal clouds: at least the first value if they spread; otherwise the cover of the model, or a share that grows with their depth, m. */
const COVER = { spread: 0.72, known: 0.08, shallow: 0.22, fullDepth: 3200, min: 0.1, max: 0.86 };
function thermalCover({ lift, cover }: Hour, depth: number): number {
  const low = cover.low ?? cover.all;
  if (lift.clouds === 'spread') return clamp(Math.max(low ?? 0, COVER.spread));
  const share = low !== null && low >= COVER.known ? low : COVER.shallow + depth / COVER.fullDepth;
  return clamp(share, COVER.min, COVER.max);
}
function thermalKind(clouds: Hour['lift']['clouds'], storm: boolean, depth: number): ThermalCloud['kind'] {
  if (storm || depth > R.towerDepth) return 'tower';
  return clouds === 'spread' ? 'spread' : 'cumulus';
}
/** Height range for the base of a storm cloud, and least height for the base of a cumulus above the ground, m. */
const BASE = { storm: 300, stormMax: 3000, min: 150 };
/** The clouds above the thermals, or a storm cloud without thermals. */
export function thermalCloudOf(hour: Hour, levels: readonly Level[], decks: readonly Deck[]): ThermalCloud | null {
  const { base, cloudTop, clouds, climb } = hour.lift;
  const deep = decks.find(deck => isDeep(deck) && deck.lo < hour.ground + BASE.stormMax);
  if (deep && hasEnergy(hour))
    return {
      lo: Math.max(deep.lo, hour.ground + BASE.storm),
      hi: deep.hi,
      value: 1,
      cover: 1,
      kind: 'tower',
      ice: isIce(levels, deep.hi),
      cloudSuck: true
    };
  if (!clouds || clouds === 'none' || base === null) return null;
  if ((climb ?? 0) < R.climbCloud || base - hour.ground < BASE.min) return null;
  const inside = decks.find(({ lo, hi }) => lo <= base + CUMULUS.over && hi >= base - CUMULUS.under);
  const storm = isStormy(hour.storm) || (!!inside && isDeep(inside) && hasEnergy(hour));
  const top = Math.max(cloudTop ?? base, storm && inside ? inside.hi : base);
  const depth = top - base;
  const cover = thermalCover(hour, depth);
  const hi = Math.max(top, base + CUMULUS.min);
  return {
    lo: base,
    hi,
    value: cover,
    cover,
    kind: thermalKind(clouds, storm, depth),
    ice: isIce(levels, hi),
    cloudSuck: depth >= R.suckDepth && (climb ?? 0) >= R.suckClimb
  };
}
