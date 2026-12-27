/** Cloud layers, and the clouds of thermals. */
import { at, cloudRh } from '../air.ts';
import { perObject } from '../cache.ts';
import type { Hour, Level } from '../hour.ts';
import { clamp } from '../math.ts';
import { isStormy, RULES as R } from '../rules.ts';
import { bandsOver } from './column.ts';
import type { Band, Deck, ThermalCloud } from './model.ts';

/** A cloud with its top at this height consists of ice. */
const isIce = (levels: readonly Level[], top: number): boolean => (at(levels, 'temp', top) ?? 0) <= R.glaciated;
const depthOf = ({ lo, hi }: Band): number => hi - lo;
const isDeep = (band: Band): boolean => depthOf(band) > R.stormDepth;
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
/** Humid air from a humidity on. */
function humidOver(levels: readonly Level[], least: number): readonly Band[] {
  const humidity = (z: number) => {
    const temp = at(levels, 'temp', z);
    const dew = at(levels, 'dew', z);
    return temp === null || dew === null ? null : cloudRh(temp, Math.min(temp, dew));
  };
  return bandsOver(levels, humidity, least);
}
/** Air humid enough for cloud. Its hour never changes. */
const humidAir = perObject((levels: readonly Level[]) => humidOver(levels, R.cloudRh));
/** The mixed air is humid up to this height above its top, m. */
const HUMID_TOP = 150;
/** Saturated layers, and humid ones that do not saturate but still have broken cloud. `mixed` is the top of the mixed air. */
export function decksOf(hour: Hour, levels: readonly Level[], mixed: number): Deck[] {
  const solid = humidOver(levels, R.cloudEdge).filter(({ value }) => value >= R.cloudFull);
  const damp = humidAir(levels).filter(({ value }) => value < R.cloudFull);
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

/**
 * Cover of thermal clouds: at least the first value, or this share of the total cover, if they spread; otherwise the low cover, or the total one
 * if it is not closed, or a share that grows with their depth, m. (av)
 */
const COVER = {
  spread: 0.72,
  ofAll: 0.85,
  known: 0.08,
  open: 0.6,
  shallow: 0.22,
  fullDepth: 3200,
  min: 0.1,
  max: 0.86
};
function thermalCover({ lift, cover: { low, all } }: Hour, depth: number): number {
  if (lift.clouds === 'spread') return clamp(Math.max(low ?? all ?? 0, (all ?? 0) * COVER.ofAll, COVER.spread));
  const isKnown = (cover: number | null): cover is number => cover !== null && cover >= COVER.known;
  const total = isKnown(all) && (low === null || all <= COVER.open) ? all : COVER.shallow + depth / COVER.fullDepth;
  return clamp(isKnown(low) ? low : total, COVER.min, COVER.max);
}
function thermalKind(clouds: Hour['lift']['clouds'], storm: boolean, depth: number): ThermalCloud['kind'] {
  if (storm || depth > R.towerDepth) return 'tower';
  return clouds === 'spread' ? 'spread' : 'cumulus';
}
/** Whether a cloud is deep enough to stand alone, with an anvil if it is frozen. The cloud of a storm can be lower. */
export const isTower = (cloud: ThermalCloud | Deck): boolean =>
  'kind' in cloud && cloud.kind === 'tower' && depthOf(cloud) > R.towerDepth;
/** A cloud that is this many times as deep as the one of the hour beside it stands alone if it has this depth, m, or spreads. (av) */
const SUDDEN = { times: 3, from: 1500 };
type AnyCloud = ThermalCloud | Deck;
const spreads = (cloud: AnyCloud): boolean => 'kind' in cloud && cloud.kind !== 'cumulus';
/** Whether the clouds of two neighbouring hours are one: they have a height in common, and more of it with a change of their kind. (av) */
export function areOneCloud(one: AnyCloud, other: AnyCloud): boolean {
  const [low, deep] = depthOf(one) < depthOf(other) ? [one, other] : [other, one];
  const isSudden = depthOf(deep) > SUDDEN.times * depthOf(low) && (spreads(deep) || depthOf(deep) >= SUDDEN.from);
  if (isTower(one) || isTower(other)) return isTower(one) && isTower(other);
  const common = Math.min(one.hi, other.hi) - Math.max(one.lo, other.lo);
  return !isSudden && common > (spreads(one) === spreads(other) ? 0 : depthOf(low) / 2);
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
  const isAround = ({ lo, hi }: Band): boolean => lo <= base + CUMULUS.over && hi >= base - CUMULUS.under;
  const inside = decks.find(isAround);
  const storm = isStormy(hour.storm) || (!!inside && isDeep(inside) && hasEnergy(hour));
  /* the clouds fill the humid air around their base (av) */
  const top = Math.max(cloudTop ?? base, humidAir(levels).find(isAround)?.hi ?? base);
  const depth = top - base;
  const cover = thermalCover(hour, depth);
  const hi = Math.max(top, base + CUMULUS.min);
  return {
    lo: base,
    hi,
    value: cover,
    cover,
    kind: thermalKind(clouds, storm, (cloudTop ?? base) - base),
    ice: isIce(levels, hi),
    cloudSuck: depth >= R.suckDepth && (climb ?? 0) >= R.suckClimb
  };
}
