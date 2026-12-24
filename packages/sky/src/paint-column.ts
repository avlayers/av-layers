/**
 * The sounding: temperature and dew point from the ground up, at one hour.
 *
 * It is leaned so that rising dry air goes straight up. That makes it readable without lessons: the bubble climbs its own
 * upright line and stops where the red line bends across it. Where red and blue meet there is cloud. Heights, colours and
 * signs are the same as in the picture of the day.
 */
import { INK } from './ink.ts';
import { flake, flock, fog, layer } from './shapes.ts';
import { clamp, f, soft } from './math.ts';
import { liftTone } from './tones.ts';
import { airAt, type Air } from './read.ts';
import { RULES as R } from './rules.ts';

interface ColumnFrame {
  readonly id: string;
  /** Paper: left and right edge of the curves, the height scale, and the heights at the bottom and top. */
  readonly x0: number;
  readonly x1: number;
  readonly y: (height: number) => number;
  readonly lo: number;
  readonly hi: number;
  /** °C in the pilot's unit, without the unit. */
  readonly degrees: (celsius: number) => string;
}
interface Column {
  readonly art: string;
  /** Where the bubble's line stands, for the wing on top of it. */
  readonly bubble: number | null;
  /** Surface temperature the ground needs before thermals reach `launch`, °C, or null when they already do or never will. */
  readonly trigger: number | null;
}

const DRY = 9.8; /* °C per km: how fast rising dry air cools */
type P = [number, number];
const path = (runs: readonly P[][]): string =>
  runs.map(r => r.map((p, i) => `${i ? 'L' : 'M'}${f(p[0])} ${f(p[1])}`).join('')).join('');

export function paintColumn(air: Air, launch: number, F: ColumnFrame): Column {
  const h = air.hour;
  const foot = Math.max(F.lo, h.ground);
  const { y } = F;
  const step = Math.max(20, (F.hi - foot) / 90);
  /* sample both curves; a gap in the data stays a gap in the line */
  const rows: { z: number; t: number; d: number | null }[] = [];
  for (let z = foot; z <= F.hi; z += step) {
    const a = airAt(h, z);
    if (a) rows.push({ z, t: a.temp, d: a.dew });
  }
  if (rows.length < 3) return { art: '', bubble: null, trigger: null };
  const lean = (t: number, z: number) => t + (DRY * (z - foot)) / 1000;
  const ts = rows.map(r => lean(r.t, r.z));
  const ds = rows.flatMap(r => (r.d === null ? [] : [lean(r.d, r.z)]));
  /* very dry air would squeeze everything else, so the dew line may leave the paper on the left */
  const right = Math.max(...ts) + 1.5;
  const left = Math.min(...ts, Math.max(Math.min(...ds, ...ts), Math.min(...ts) - 14)) - 1.5;
  const X = (t: number, z: number) => F.x0 + ((lean(t, z) - left) / (right - left)) * (F.x1 - F.x0);
  const inside = (v: number) => clamp(v, F.x0, F.x1);
  const lineOf = (pick: (r: (typeof rows)[number]) => number | null) => {
    const out: P[][] = [[]];
    let last = -1e9;
    for (const r of rows) {
      const t = pick(r);
      if (t === null || r.z - last > step * 1.5) {
        if (out.at(-1)!.length) out.push([]);
      }
      if (t !== null) out.at(-1)!.push([inside(X(t, r.z)), y(r.z)]);
      last = r.z;
    }
    return out.filter(r => r.length > 1);
  };
  let g = '';

  /* clouds first: a layer is a layer here too */
  const wide = F.x1 - F.x0;
  const across = (z: number): P[] => [
    [F.x0, y(z)],
    [F.x0 + wide / 2, y(z)],
    [F.x1, y(z)]
  ];
  air.decks.forEach((d, i) => {
    if (d.lo > F.hi) return;
    const top = Math.min(d.hi, F.hi + 200);
    g +=
      d.cover >= R.coverFull
        ? `<g opacity="${f(0.45 + 0.4 * d.cover)}">${layer(across(top), across(d.lo), { id: `${F.id}k${i}`, bump: 26, dark: 0.35 })}</g>`
        : `<g opacity=".8">${flock(
            F.x0,
            F.x1,
            () => y(top),
            () => y(d.lo),
            d.cover,
            { size: 44, seed: i * 5 }
          )}</g>`;
  });
  if (air.heap && air.heap.lo < F.hi)
    g += `<g opacity=".85">${flock(
      F.x0,
      F.x1,
      () => y(Math.min(air.heap!.hi, F.hi + 200)),
      () => y(air.heap!.lo),
      air.heap.cover,
      { size: 44, seed: 3 }
    )}</g>`;
  if (air.fog !== null) g += fog(across(air.fog), y(foot), `${F.id}g`);

  /* lines of equal temperature lean, because the paper does; freezing is the blue one */
  for (let t = -60; t <= 50; t += 10) {
    const a: P = [X(t, foot), y(foot)];
    const b: P = [X(t, F.hi), y(F.hi)];
    if (b[0] < F.x0 || a[0] > F.x1) continue;
    const cut = (v: number): P => [v, a[1] + ((b[1] - a[1]) * (v - a[0])) / (b[0] - a[0] || 1)];
    const p = a[0] < F.x0 ? cut(F.x0) : a;
    const q = b[0] > F.x1 ? cut(F.x1) : b;
    g += `<path d="M${f(p[0])} ${f(p[1])}L${f(q[0])} ${f(q[1])}" stroke="${t ? INK.ink : INK.ice}" stroke-opacity="${t ? 0.13 : 0.75}" stroke-width="${t ? 1 : 1.8}"${t ? '' : ' stroke-dasharray=".5 5" stroke-linecap="round"'}/>`;
    const lx = clamp(q[0], F.x0 + 12, F.x1 - 10);
    const ly = q[1] < 16 ? 13 : q[1] + 4;
    g += t
      ? `<text x="${f(lx)}" y="${f(ly)}" font-size="12" font-weight="640" text-anchor="middle" fill="${INK.inkSoft}" stroke="${INK.skyTop}" stroke-width="3" stroke-opacity=".8" paint-order="stroke">${F.degrees(t)}</text>`
      : flake(lx, Math.max(11, ly - 4), 6.5);
  }

  /* lids: the same brown line and warm glow as in the day, with how much warmer it gets */
  air.lids.forEach((l, i) => {
    if (l.lo > F.hi) return;
    const a = Math.max(l.lo, foot);
    const k = clamp(l.gain / 4, 0.25, 1);
    const y1 = y(a);
    const y0 = Math.min(y(Math.min(l.hi, F.hi)), y1 - 6);
    g += `<defs><linearGradient id="${F.id}l${i}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${INK.lidFill}" stop-opacity=".05"/><stop offset="1" stop-color="${INK.lidFill}" stop-opacity="${f(0.35 + 0.4 * k)}"/></linearGradient></defs><rect x="${f(F.x0)}" y="${f(y0)}" width="${f(wide)}" height="${f(y1 - y0)}" fill="url(#${F.id}l${i})"/><path d="M${f(F.x0)} ${f(l.onGround ? y0 : y1)}H${f(F.x1)}" stroke="${INK.lid}" stroke-width="${f(1.6 + 1.6 * k)}" stroke-linecap="round"/>`;
  });

  /* the bubble: straight up from the ground to the top of the lift */
  let bubble: number | null = null;
  let trigger: number | null = null;
  const envAt = (z: number) => airAt(h, z)?.temp ?? null;
  if (air.lift) {
    const top = Math.min(air.lift.top, F.hi);
    const t = envAt(air.lift.top) ?? envAt(top);
    if (t !== null) {
      bubble = inside(X(t, air.lift.top));
      const w = 15;
      const yt = y(top);
      const yb = y(foot);
      g += `<path d="M${f(bubble - w * 0.55)} ${f(yb)}L${f(bubble - w)} ${f(yt + 13)}q0 -13 ${w} -13t${w} 13L${f(bubble + w * 0.55)} ${f(yb)}Z" fill="${liftTone(air.lift.climb)}" fill-opacity=".95" stroke="${INK.liftEdge}" stroke-opacity=".5" stroke-width="1.3"/>`;
      const n = Math.min(Math.max(1, Math.round(air.lift.climb)), Math.floor((yb - yt - 18) / 12) + 1);
      for (let i = 0; i < n; i++)
        g += `<path d="M${f(bubble - 6)} ${f(yt + 23 + i * 11)}l6 -6 6 6" fill="none" stroke="${INK.white}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"${air.lift.torn ? ' stroke-dasharray="3 3"' : ''}/>`;
    }
  } else if (launch > foot && h.temp !== null) {
    /* how warm the ground has to get before its bubbles make it to launch and a little above */
    const goal = launch + 250;
    const t = envAt(goal);
    if (t !== null) {
      let need = -99;
      for (let z = foot; z <= goal; z += 50) {
        const e = envAt(z);
        if (e !== null) need = Math.max(need, lean(e, z));
      }
      if (need > h.temp + 0.3 && need < h.temp + 25) trigger = need;
    }
  }

  const red = path(lineOf(r => r.t));
  const blue = path(lineOf(r => r.d));
  const draw = (d: string, col: string, w: number) =>
    `<path d="${d}" fill="none" stroke="${INK.white}" stroke-opacity=".75" stroke-width="${w + 2.6}" stroke-linecap="round" stroke-linejoin="round"/><path d="${d}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
  g += draw(blue, INK.rain, 2.7) + draw(red, INK.no, 3.1);
  return { art: g, bubble, trigger };
}
void soft;
