/** Cloud layers, cumulus, thunderclouds and lightning. */
import type { Feature } from '../../day/index.ts';
import { clamp } from '../../math.ts';
import { RULES as R } from '../../rules.ts';
import { bolt, cirrus, cloud, flock, heightOn, layer, lens, tower, updraft, type Pt } from '../../shapes/index.ts';
import { between, type Paper } from './paper.ts';

/** A wave lifts the air at the height of this layer. */
const inWave = ({ features }: Paper, feature: Feature): boolean =>
  features.some(
    ({ kind, lo, hi }) => kind === 'wave' && lo.some((z, i) => z - 400 < feature.lo[0] && hi[i] + 400 > feature.hi[0])
  );
function lenses({ start, end, y, small }: Paper, feature: Feature): string {
  const size = small ? 16 : 46;
  let out = '';
  for (let x = start(feature) + size * 0.8; x < end(feature); x += size * 1.9)
    out += lens(x, y(feature.hi[0]) + 4, size);
  return out;
}
/** A layer this deep hides the sun, m. */
const THICK = 1000;
function deck(paper: Paper, feature: Feature<'deck'>, n: number): string {
  const { y, hi, floor, top, small, id, start, end, along } = paper;
  const { level } = feature.layers.at(-1)!;
  if (feature.lo.every(z => z > hi)) return '';
  if (level !== 'low' && feature.hi[0] - feature.lo[0] < 700 && inWave(paper, feature)) return lenses(paper, feature);
  const cover = feature.values.reduce((a, b) => a + b, 0) / feature.values.length;
  if (level === 'high' && feature.layers.some(({ ice }) => ice)) {
    const head = Math.max(3, y(Math.min(hi, feature.hi[0])));
    return cirrus(start(feature), end(feature), head, Math.max(12, y(feature.lo[0]) - head), cover);
  }
  const roof = along(feature, feature.hi).map(([x, at]): Pt => [x, Math.max(top - 4, at)]);
  const base = along(feature, feature.lo).map(([x, at]): Pt => [x, Math.max(roof[0][1] + 5, Math.min(floor, at))]);
  if (cover >= R.coverFull) {
    const depth = Math.max(...feature.hi) - Math.min(...feature.lo);
    return layer(roof, base, { id: `${id}d${n}`, bump: small ? 10 : 26, cover, thick: depth > THICK });
  }
  return flock(
    start(feature),
    end(feature),
    x => heightOn(roof, x),
    x => heightOn(base, x),
    cover,
    { size: small ? 13 : 44, seed: n * 7 }
  );
}
export const decks = (paper: Paper): string =>
  paper
    .all('deck')
    .map((feature, n) => deck(paper, feature, n))
    .join('');

/** Arrows below the cumulus that can pull a glider in. */
function pull({ airs, x, y }: Paper, { hours, layers, lo }: Feature<'cumulus'>): string {
  const strong = layers.flatMap(({ cloudSuck }, i) => (cloudSuck ? [i] : []));
  if (!strong.length) return '';
  const i = strong[strong.length >> 1];
  const lift = airs.find(({ hour }) => hour.hour === hours[i])?.lift;
  return updraft(x(hours[i]), y(lo[i]) + 4, lift?.climb ?? 0);
}
function row(paper: Paper, feature: Feature<'cumulus'>, n: number): string {
  const { x, y, hi, right, start, end, small, big } = paper;
  if (feature.lo.every(z => z > hi + 100)) return '';
  const cover = Math.max(...feature.values);
  const spread = feature.layers.at(-1)!.kind === 'spread';
  const size = small ? 13 : 30 + 16 * cover;
  const gap = size * (spread ? 0.82 : 0.95 + 1.1 * (1 - cover));
  const places = feature.hours.map(x);
  const heightAt = (heights: readonly number[], at: number) => y(between(places, heights, at));
  let out = '';
  for (let at = start(feature) + size * 0.55, i = 0; at < end(feature) - size * 0.2 || i === 0; at += gap, i++) {
    const base = heightAt(feature.lo, at);
    out += cloud(
      Math.min(at, right - size * 0.4),
      base,
      size * (0.85 + (0.3 * ((i * 37) % 10)) / 10),
      clamp(base - heightAt(feature.hi, at), size * 0.42, small ? size * 0.6 : 58),
      { grey: spread && cover > R.coverGrey, seed: i + n * 11 }
    );
  }
  return big ? out + pull(paper, feature) : out;
}
const isTower = ({ layers }: Feature<'cumulus'>): boolean => layers[0].kind === 'tower';
export const cumulus = (paper: Paper): string =>
  paper
    .all('cumulus')
    .map((feature, n) => (isTower(feature) ? '' : row(paper, feature, n)))
    .join('');

const towersOf = ({ all }: Paper) => all('cumulus').filter(isTower);
const rising = (a: number, b: number): number => a - b;
export function towers(paper: Paper): string {
  const { x, y, hi, id, left, right, small, step } = paper;
  return towersOf(paper)
    .map((feature, n) => {
      const x0 = x(feature.hours[0] - step / 2);
      const x1 = x(feature.hours.at(-1)! + step / 2);
      const grow = small ? 0 : Math.max(0, 34 - (x1 - x0)) / 2;
      const lows = feature.lo.filter(z => z > 0).sort(rising);
      const base = Math.max(small ? 14 : 34, y(lows[lows.length >> 1]));
      const top = Math.max(...feature.hi);
      return tower(
        Math.max(left - 4, x0 - grow),
        Math.min(right + 4, x1 + grow),
        base,
        Math.max(3, y(top)),
        feature.layers.some(({ ice }) => ice) || top > hi,
        `${id}t${n}`
      );
    })
    .join('');
}
/** Lightning under the tower of the same hours, or under a tower of its own if the forecast has no such cloud. */
function storm(paper: Paper, feature: Feature, n: number): string {
  const { x, y, id, small, big, step } = paper;
  const x0 = x(feature.hours[0] - step / 2);
  const x1 = x(feature.hours.at(-1)! + step / 2);
  const middle = (x0 + x1) / 2;
  const wide = Math.max(small ? 9 : 34, x1 - x0);
  const strongest = feature.values.indexOf(Math.max(...feature.values));
  const sure = feature.values[strongest] >= 2;
  const trunk = towersOf(paper).find(({ hours }) => hours.some(hour => feature.hours.includes(hour)));
  const low = trunk ? [...trunk.lo].sort(rising)[0] : feature.lo[strongest];
  const base = Math.max(small ? 14 : 34, y(low));
  const own = trunk
    ? ''
    : tower(middle - wide / 2, middle + wide / 2, base, sure ? 3 : Math.max(3, base - 84), sure, `${id}s${n}`);
  const flash = bolt(trunk ? middle : middle - wide * 0.1, base + (small ? 8 : 20), small ? 0.85 : 1.9, !sure);
  const second = big && wide > 60 ? bolt(middle + wide * 0.28, base + 15, 1.3, !sure) : '';
  return own + flash + second;
}
export const storms = (paper: Paper): string =>
  paper
    .all('storm')
    .map((feature, n) => storm(paper, feature, n))
    .join('');
