/** Clouds: layers, the fair-weather ones on their base, towers and their lightning. */
import type { Thing } from '../../day/index.ts';
import { INK } from '../../ink.ts';
import { clamp, f } from '../../math.ts';
import { RULES as R } from '../../rules.ts';
import { bolt, cloud, flock, heightOn, layer, lens, LINE, tower, wisps, type Pt } from '../../shapes/index.ts';
import { between, type Paper } from './paper.ts';

/** A layer lies in a wave when one lifts the air at its height. */
const inWave = ({ things }: Paper, thing: Thing): boolean =>
  things.some(
    ({ kind, lo, hi }) => kind === 'wave' && lo.some((z, i) => z - 400 < thing.lo[0] && hi[i] + 400 > thing.hi[0])
  );
/** A row of lens clouds, how pilots know a wave. */
function lenses({ start, end, y, small }: Paper, thing: Thing): string {
  const size = small ? 16 : 46;
  let out = '';
  for (let x = start(thing) + size * 0.8; x < end(thing); x += size * 1.9) out += lens(x, y(thing.hi[0]) + 4, size);
  return out;
}
function deck(paper: Paper, thing: Thing, n: number): string {
  const { y, hi, floor, top, small, id, start, end, along } = paper;
  const { level, ice } = thing.fact;
  if (thing.lo.every(z => z > hi)) return '';
  if (level !== 'low' && thing.hi[0] - thing.lo[0] < 700 && inWave(paper, thing)) return lenses(paper, thing);
  const cover = thing.k.reduce((a, b) => a + b, 0) / thing.k.length;
  if (ice && level === 'high') {
    const head = Math.max(3, y(Math.min(hi, thing.hi[0])));
    return wisps(start(thing), end(thing), head, Math.max(12, y(thing.lo[0]) - head), cover);
  }
  const roof = along(thing, thing.hi).map(([x, at]): Pt => [x, Math.max(top - 4, at)]);
  const base = along(thing, thing.lo).map(([x, at]): Pt => [x, Math.max(roof[0][1] + 5, Math.min(floor, at))]);
  if (cover >= R.coverFull) {
    const thick = Math.max(...thing.hi) - Math.min(...thing.lo);
    return layer(roof, base, { id: `${id}d${n}`, bump: small ? 10 : 26, dark: clamp(cover * 0.6 + thick / 5000) });
  }
  return flock(
    start(thing),
    end(thing),
    x => heightOn(roof, x),
    x => heightOn(base, x),
    cover,
    { size: small ? 13 : 44, seed: n * 7 }
  );
}
export const decks = (paper: Paper): string =>
  paper
    .all('deck')
    .map((thing, n) => deck(paper, thing, n))
    .join('');

/** Two arrows up into the base: these clouds pull. */
const pull = (x: number, y: number): string =>
  `<path d="M${f(x - 9)} ${f(y + 13)}q7 -3 8 -12M${f(x + 9)} ${f(y + 13)}q-7 -3 -8 -12M${f(x - 5)} ${f(y + 5)}l4.5 -5 1.5 6M${f(x + 5)} ${f(y + 5)}l-4.5 -5 -1.5 6" ${LINE} stroke="${INK.white}" stroke-width="2"/>`;
function row(paper: Paper, thing: Thing, n: number): string {
  const { x, y, hi, right, start, end, small, big } = paper;
  if (thing.lo.every(z => z > hi + 100)) return '';
  const cover = Math.max(...thing.k);
  const spread = thing.fact.kind === 'spread';
  const size = small ? 13 : 30 + 16 * cover;
  const gap = size * (spread ? 0.82 : 0.95 + 1.1 * (1 - cover));
  const places = thing.hours.map(x);
  const heightAt = (heights: readonly number[], at: number) => y(between(places, heights, at));
  let out = '';
  for (let at = start(thing) + size * 0.55, i = 0; at < end(thing) - size * 0.2 || i === 0; at += gap, i++) {
    const base = heightAt(thing.lo, at);
    out += cloud(
      Math.min(at, right - size * 0.4),
      base,
      size * (0.85 + (0.3 * ((i * 37) % 10)) / 10),
      clamp(base - heightAt(thing.hi, at), size * 0.42, small ? size * 0.6 : 58),
      { grey: spread && cover > 0.8, seed: i + n * 11 }
    );
  }
  if (!thing.fact.suck || !big) return out;
  const middle = places[Math.floor(places.length / 2)];
  return out + pull(middle, heightAt(thing.lo, middle) + 8);
}
export const cumulus = (paper: Paper): string =>
  paper
    .all('heap')
    .map((thing, n) => (thing.fact.kind === 'tower' ? '' : row(paper, thing, n)))
    .join('');

const towersOf = ({ all }: Paper): readonly Thing[] => all('heap').filter(({ fact }) => fact.kind === 'tower');
const rising = (a: number, b: number): number => a - b;
export function towers(paper: Paper): string {
  const { x, y, hi, id, left, right, small, step } = paper;
  return towersOf(paper)
    .map((thing, n) => {
      const x0 = x(thing.hours[0] - step / 2);
      const x1 = x(thing.hours.at(-1)! + step / 2);
      const grow = small ? 0 : Math.max(0, 34 - (x1 - x0)) / 2;
      const lows = thing.lo.filter(z => z > 0).sort(rising);
      const base = Math.max(small ? 14 : 34, y(lows[lows.length >> 1]));
      const top = Math.max(...thing.hi);
      return tower(
        Math.max(left - 4, x0 - grow),
        Math.min(right + 4, x1 + grow),
        base,
        Math.max(3, y(top)),
        !!thing.fact.ice || top > hi,
        `${id}t${n}`
      );
    })
    .join('');
}
/** Lightning under the tower of the same hours, or under one of its own when the clouds do not show it. */
function storm(paper: Paper, thing: Thing, n: number): string {
  const { x, y, id, small, big, step } = paper;
  const x0 = x(thing.hours[0] - step / 2);
  const x1 = x(thing.hours.at(-1)! + step / 2);
  const middle = (x0 + x1) / 2;
  const wide = Math.max(small ? 9 : 34, x1 - x0);
  const strongest = thing.k.indexOf(Math.max(...thing.k));
  const sure = thing.k[strongest] >= 2;
  const trunk = towersOf(paper).find(({ hours }) => hours.some(hour => thing.hours.includes(hour)));
  const low = trunk ? [...trunk.lo].sort(rising)[0] : thing.lo[strongest];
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
    .map((thing, n) => storm(paper, thing, n))
    .join('');
