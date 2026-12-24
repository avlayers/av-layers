/** Signs that lie on the ground. */
import { INK } from '../ink.ts';
import { f, steady } from '../math.ts';
import { LINE, type Pt } from './line.ts';

/** Fog: white from the ground up, with a soft rolling top. */
export function fog(top: readonly Pt[], ground: number, id: string): string {
  const [x0, first] = top[0];
  const x1 = top.at(-1)![0];
  const highest = Math.min(...top.map(([, y]) => y));
  const count = Math.max(2, Math.round((x1 - x0) / 34));
  const wide = (x1 - x0) / count;
  const heightAt = (i: number) => top[Math.min(top.length - 1, Math.round((i / count) * (top.length - 1)))][1];
  let d = `M${f(x0)} ${f(ground)}L${f(x0)} ${f(first)}`;
  for (let i = 0; i < count; i++)
    d += `q${f(wide / 2)} ${f(-7 - 3 * steady(i))} ${f(wide)} ${f(heightAt(i + 1) - (i ? heightAt(i) : first))}`;
  d += `L${f(x1)} ${f(ground)}Z`;
  return `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${f(highest - 6)}" y2="${f(ground)}"><stop offset="0" stop-color="${INK.white}" stop-opacity=".78"/><stop offset=".5" stop-color="${INK.fogTop}" stop-opacity=".97"/><stop offset="1" stop-color="${INK.fogLow}"/></linearGradient></defs><path d="${d}" fill="url(#${id})" stroke="${INK.cloudEdge}" stroke-width="1" stroke-opacity=".8"/>`;
}

/** The way smoke takes from a chimney: with the wind, straight up, or flat under a lid. */
function plume(x: number, y: number, lid: number | null, blow: number): string {
  const strength = Math.min(1, Math.abs(blow));
  if (strength > 0.35) {
    const way = blow >= 0 ? 1 : -1;
    const lift = 1 - strength;
    return `M${f(x)} ${f(y)}c${f(way * 6)} -3 ${f(way * 12)} ${f(-2 - lift * 10)} ${f(way * 24)} ${f(-3 - lift * 12)}s${f(way * 14)} 1 ${f(way * 22)} -1`;
  }
  if (lid === null) return `M${f(x)} ${f(y)}c-4 -5 5 -8 1 -14s4 -8 2 -13`;
  const top = Math.max(lid + 3, y - 45);
  const middle = (y + top) / 2;
  return `M${f(x)} ${f(y)}C${f(x - 3)} ${f(middle)} ${f(x + 3)} ${f(middle)} ${f(x)} ${f(top + 4)}M${f(x - 26)} ${f(top + 1)}q13 -3 26 1.5q14 -5 32 -.5`;
}
/** Chimney smoke in the valley: rises, then goes flat under a lid or blows with the wind. Any pilot can read it. */
export function smoke(x: number, y: number, lid: number | null, blow: number): string {
  const d = plume(x + 1.8, y - 15, lid, blow);
  const house = `<path d="M${f(x - 7)} ${f(y)}v-6.5l6-4.5 6 4.5v6.5z" fill="${INK.white}" stroke="${INK.deep}" stroke-width="1.3" stroke-linejoin="round"/><path d="M${f(x + 1.8)} ${f(y - 10)}v-4.5" stroke="${INK.deep}" stroke-width="2.2"/>`;
  return `<path d="${d}" ${LINE} stroke="${INK.sink}" stroke-width="4.2" stroke-opacity=".34"/><path d="${d}" ${LINE} stroke="${INK.sink}" stroke-width="1.7" stroke-opacity=".85"/>${house}`;
}
