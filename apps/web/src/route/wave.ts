/** Mountain wave: the air cut open along the wind. Rising air purple, sinking air brown, a curl where it turns over, a lens where it clouds. */
import { valueOf, type AirColumn, type Reading } from '@av/feed';
import { bearing, latLon, pointName, step, windOver, type Blow, type Pos } from '@av/pilot';
import { clamp, f } from '@av/sky/math';
import { light } from '@av/tokens';
import { S } from '../core/state.ts';
import { chosen, feed, U, weekOf } from '../core/world.ts';
import { INK, PAPER, SOFT, text } from '../paint/text.ts';

/** Length of the cut, m, the height the wind is read at, and the heights drawn. */
const LENGTH = 26_000;
const STEER_M = 3200;
const LOW = 500;
const HIGH = 6500;
const ROTOR_M = 1600;
const CLOUD = 90;
const UP = [
  [243, 248, 252],
  [228, 218, 243],
  [198, 176, 227],
  [162, 127, 208],
  [125, 84, 184],
  [87, 47, 147]
] as const;
const DOWN = [
  [243, 248, 252],
  [240, 227, 220],
  [224, 196, 184],
  [199, 154, 138],
  [168, 112, 96]
] as const;
const blowAt = (at: Pos, z: number): Blow | null => {
  const hour = valueOf(weekOf(latLon(at)))?.at(S.t);
  return hour ? windOver(hour, z) : null;
};

interface Wave {
  readonly from: number;
  readonly at: Pos;
  readonly columns: readonly AirColumn[];
}
/** The cut through a place, along the wind of the hour on the screen. */
export function waveThrough(at: Pos): Reading<Wave> {
  const week = weekOf(latLon(at));
  if (week.state !== 'ready') return week;
  const wind = blowAt(at, STEER_M);
  if (!wind) return { state: 'blank', why: 'outside' };
  const start = step(at, wind.from, LENGTH / 2);
  const end = step(at, wind.from + 180, LENGTH / 2);
  const cut = feed().cut(start, end, S.t, chosen());
  return cut.state === 'ready' ? { state: 'ready', value: { from: bearing(at, start), at, columns: cut.value } } : cut;
}
const between = (z: readonly number[], values: readonly (number | null)[], at: number): number | null => {
  let i = z.findIndex(level => level >= at);
  if (i < 0 || (i === 0 && z[0]! > at + 200)) return null;
  i = Math.max(1, i);
  const a = values[i - 1];
  const b = values[i];
  return a == null || b == null ? null : a + (b - a) * clamp((at - z[i - 1]!) / (z[i]! - z[i - 1]! || 1));
};
const color = (v: number): string => {
  const ramp = v > 0 ? UP : DOWN;
  const n = clamp(Math.abs(v) * (v > 0 ? 2.3 : 1.35), 0, ramp.length - 1.001);
  const i = Math.max(1, Math.floor(n));
  const k = clamp(n - i);
  const a = ramp[i]!;
  const b = ramp[Math.min(i + 1, ramp.length - 1)]!;
  return `rgba(${a.map((c, q) => Math.round(c + (b[q]! - c) * k)).join()},${clamp(n * 0.95).toFixed(2)})`;
};

/** Columns that turn over near the ground, and clouds that stand in the wave: one mark for each group of neighbours. */
function groups(
  columns: readonly AirColumn[],
  test: (column: AirColumn) => number | null
): readonly { readonly metres: number; readonly z: number }[] {
  const out: { metres: number; z: number }[] = [];
  let run: { readonly metres: number; readonly z: number }[] = [];
  const close = () => {
    if (run.length) out.push(run[run.length >> 1]!);
    run = [];
  };
  for (const column of columns) {
    const z = test(column);
    if (z === null) close();
    else run.push({ metres: column.metres, z });
  }
  close();
  return out;
}
const rotors = (columns: readonly AirColumn[]) =>
  groups(columns, ({ ground, z, along }) => {
    const i = z.findIndex((level, n) => (along[n] ?? 0) < -0.5 && level - (ground ?? 0) < ROTOR_M);
    return i < 0 ? null : (ground ?? z[i]!) + 350;
  });
const lenses = (columns: readonly AirColumn[]) =>
  groups(columns, ({ z, humidity }) => {
    const i = z.findIndex((level, n) => level > 2600 && (humidity[n] ?? 0) >= CLOUD);
    return i < 0 ? null : z[i]!;
  });

export function wavePicture({ columns, at, from }: Wave, w: number, h = 236): string {
  const left = 44;
  const wide = w - left - 8;
  const x = (metres: number) => left + (metres / columns.at(-1)!.metres) * wide;
  const y = (z: number) => h - ((z - LOW) / (HIGH - LOW)) * (h - 4);
  const rows = 44;
  const tall = (h - 4) / rows;
  const format = U();
  let out = `<defs><filter id="wave-soft" x="0" y="0" width="1" height="1"><feGaussianBlur stdDeviation="${f(wide / columns.length)} 3"/></filter></defs><rect x="${left}" width="${wide}" height="${h}" fill="var(--wm-sky-low)"/><g filter="url(#wave-soft)"><rect x="${left}" width="${wide}" height="${h}" fill="none"/>`;
  /* small tiles, each as wide as its column, softened into one picture */
  columns.forEach((column, i) => {
    const a = i ? (x(columns[i - 1]!.metres) + x(column.metres)) / 2 : left;
    const b = i < columns.length - 1 ? (x(column.metres) + x(columns[i + 1]!.metres)) / 2 : left + wide;
    for (let j = 0; j < rows; j++) {
      const v = between(column.z, column.rise, HIGH - ((j + 0.5) * (HIGH - LOW)) / rows);
      if (v !== null && Math.abs(v) > 0.12)
        out += `<rect x="${f(a - 0.3)}" y="${f(j * tall)}" width="${f(b - a + 0.6)}" height="${f(tall + 0.6)}" fill="${color(v)}"/>`;
    }
  });
  out += '</g>';
  for (const { metres, z } of lenses(columns))
    out += `<path d="M${f(x(metres) - 25)} ${f(y(z))}c10-9 38-9 50 0-12 5-38 5-50 0z" fill="#fff" stroke="#64748a" stroke-width="1.300"/>`;
  out += `<path d="M${left} ${h}${columns.map(({ metres, ground }) => `L${f(x(metres))} ${f(y(ground ?? LOW))}`).join('')}V${h}Z" fill="var(--wm-ground)" stroke="#2f4a40" stroke-width="1.300" stroke-opacity=".55"/>`;
  for (const { metres, z } of rotors(columns))
    out += `<g transform="translate(${f(x(metres))} ${f(y(z))})" data-hold="Rotor: air that turns over"><circle r="13" fill="${PAPER}" fill-opacity=".85"/><path d="M-2 7.500a7.500 7.500 0 1 1 6-3M7.500 -1.500L4.500 5l-6-2" fill="none" stroke="${light.no}" stroke-width="2.800" stroke-linecap="round" stroke-linejoin="round"/></g>`;
  for (const z of [2000, 4000, 6000])
    out += `<path d="M${left} ${f(y(z))}h${wide}" stroke="${INK}" stroke-opacity=".14"/>${text(left - 6, y(z) + 5, format.height(z).replace(',', ''), { align: 'end', color: SOFT })}`;
  for (const z of [3000, 4000, 5000, 6000]) {
    const speed = blowAt(at, z)?.speed;
    if (speed === undefined) continue;
    const no = speed > S.limits.gust;
    const care = speed > S.limits.wind;
    const ink = no ? '#fff' : care ? light.ink : INK;
    const words = format.wind(speed);
    out += `<rect x="${left + 6}" y="${f(y(z) - 10.5)}" width="${f(35 + words.length * 8.6)}" height="21" rx="10.500" fill="${no ? light.no : care ? light.care : PAPER}"/><path d="M${left + 14} ${f(y(z))}h13m-5 -4.500l5 4.500 -5 4.500" fill="none" stroke="${ink}" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round"/>${text(left + 33, y(z) + 5, words, { size: 14.5, weight: 780, color: ink })}`;
  }
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Mountain wave along the wind from ${pointName(from)}">${out}</svg>`;
}
