/** The whole flight from the side, on the same picture as a launch: hills, lift, clouds on their base, circles where you climb, turnpoints where they are. */
import type { Airspace } from '@av/feed';
import { distance, warns, type Flight, type Pos, type Relief } from '@av/pilot';
import { liftTone, RULES, shapes, sock } from '@av/sky';
import { clamp, f, mix } from '@av/sky/math';
import { light } from '@av/tokens';
import { markSvg } from '@av/ui';
import { NO_BAR, wetOf } from '../core/bar.ts';
import { airAlong, groundPath, type Along } from '../paint/section.ts';
import { INK, skyGradient, text } from '../paint/text.ts';
import { weather } from '../paint/weather.ts';
import { wing } from '../paint/wing.ts';
import { flownPath, flownWay, wingOn, type Way } from './way.ts';

type Point = readonly [x: number, y: number];
type Stretch = Flight['stretches'][number];
interface Ground extends Along {
  readonly ground: number;
}
/** Everything a part of the picture is measured with. */
interface Paper {
  readonly flight: Flight;
  readonly points: readonly Pos[];
  readonly under: readonly Ground[];
  readonly w: number;
  readonly h: number;
  readonly lo: number;
  readonly hi: number;
  /** Paper for one stretch. */
  readonly cell: number;
  /** Where metres along the line and heights are. */
  x(metres: number): number;
  y(z: number): number;
}
/** Free at both ends of the line, px. */
const EDGE = 15;
/** Heights along the whole line, and at least this many on a leg. */
const STEPS = 150;
const LEG_STEPS = 4;
function groundUnder(points: readonly Pos[], relief: Relief, metres: number): readonly Ground[] {
  let before = 0;
  let ground = 0;
  return points.slice(1).flatMap((to, i) => {
    const from = points[i]!;
    const length = distance(from, to);
    const count = Math.max(LEG_STEPS, Math.round((STEPS * length) / metres));
    const start = before;
    before += length;
    /* a leg begins where the one before it ended */
    return Array.from({ length: count + (i ? 0 : 1) }, (_, n): Ground => {
      const share = (n + (i ? 1 : 0)) / count;
      const at: Pos = [mix(from[0], to[0], share), mix(from[1], to[1], share)];
      ground = relief.at(...at) ?? ground;
      return { metres: start + length * share, at, ground };
    });
  });
}
/** The picture reaches at least this high, and with high lift this far over it, but no higher than `most`, m. */
const CEILING = { least: 3300, over: 420, most: 4400 };
const CELLAR = 90;
function paperOf(flight: Flight, points: readonly Pos[], relief: Relief, w: number, h: number): Paper {
  const { stretches, metres } = flight;
  const under = groundUnder(points, relief, metres);
  const tops = stretches.map(({ air }) => Math.min((air?.top ?? 0) + CEILING.over, CEILING.most));
  const hi = Math.max(CEILING.least, ...tops);
  const lo = Math.min(...under.map(({ ground }) => ground)) - CELLAR;
  const wide = w - EDGE * 2;
  return {
    flight,
    points,
    under,
    w,
    h,
    lo,
    hi,
    cell: wide / stretches.length,
    x: at => EDGE + (at / metres) * wide,
    y: z => h - 5 - ((z - lo) / (hi - lo)) * (h - 10)
  };
}

/** A smooth line through points. */
function curve(points: readonly Point[]): string {
  const bends = points.slice(1).map((to, i) => {
    const from = points[i]!;
    const before = points[i - 1] ?? from;
    const after = points[i + 2] ?? to;
    const out: Point = [from[0] + (to[0] - before[0]) / 6, from[1] + (to[1] - before[1]) / 6];
    const into: Point = [to[0] - (after[0] - from[0]) / 6, to[1] - (after[1] - from[1]) / 6];
    return `C${[out, into, to].map(([x, y]) => `${f(x)} ${f(y)}`).join(' ')}`;
  });
  return bends.join('');
}
/** The hill of lift over the line. A picture to share can lie over the pane it was made from, so each has names of its own. */
function liftArt({ flight: { stretches }, w, h, lo, hi, cell, x, y }: Paper, own: string): string {
  const topOf = ({ air }: Stretch): number => {
    if (!air) return y(lo);
    const lifts = (air.climb ?? 0) >= RULES.climbMin;
    return y(lifts ? clamp(air.top ?? air.ground, air.ground, hi - 40) : air.ground);
  };
  const points: readonly Point[] = [
    [0, topOf(stretches[0]!)],
    ...stretches.map((one): Point => [x(one.metres) + cell / 2, topOf(one)]),
    [w, topOf(stretches.at(-1)!)]
  ];
  const ridge = `M0 ${f(points[0]![1])}${curve(points)}`;
  const colours = stretches.map(
    ({ air }, i) =>
      `<stop offset="${((i + 0.5) / stretches.length).toFixed(3)}" stop-color="${liftTone(air?.climb ?? 0)}"/>`
  );
  return (
    `<defs>${skyGradient(`route-sky-${own}`)}<linearGradient id="route-lift-${own}">${colours.join('')}</linearGradient></defs>` +
    `<rect width="${w}" height="${h}" fill="url(#route-sky-${own})"/>` +
    `<path d="${ridge}V${h}H0Z" fill="url(#route-lift-${own})" fill-opacity=".9"/><path d="${ridge}" fill="none" stroke="#7a2638" stroke-width="1.500" stroke-opacity=".5"/>`
  );
}
/** Heaps on their base, evenly spread, where it does not rain; and rain and storms where they are. */
function cloudArt({ flight: { stretches }, w, h, hi, cell, y }: Paper): string {
  const count = Math.ceil((w - 54) / 47);
  const heaps = Array.from({ length: count }, (_, i) => {
    const x = 34 + i * 47;
    const { air } = stretches[clamp(Math.floor((x - EDGE) / cell), 0, stretches.length - 1)]!;
    if (!air?.base || air.base >= hi - 60 || wetOf(air)) return '';
    return shapes.cloud(x, y(air.base), 27, 12, { grey: !!air.storm, seed: x });
  });
  const wet = stretches.map(({ air }) => ({ ...NO_BAR, sky: wetOf(air) }));
  return heaps.join('') + weather(wet, EDGE, cell, 0, h - 10, false);
}
/** The parts that stop the flight, or ask for care. */
function warnings({ flight: { stretches }, w, h, cell, x }: Paper): string {
  const last = stretches.length - 1;
  return stretches
    .map(({ verdict, metres }, i) => {
      const isStart = stretches[i - 1]?.verdict !== verdict;
      if (!warns(verdict) || !isStart) return '';
      const beyond = stretches.findIndex((one, n) => n > i && one.verdict !== verdict);
      const end = beyond < 0 ? last : beyond - 1;
      const left = i ? x(metres) : 0;
      const right = end < last ? x(stretches[end]!.metres) + cell : w;
      const ink = verdict === 'no' ? light.no : light.care;
      const box = `x="${f(left)}" width="${f(right - left)}"`;
      return `<rect ${box} height="${h}" fill="${ink}" fill-opacity="${verdict === 'no' ? 0.24 : 0.15}"/><rect ${box} height="5" fill="${ink}"/>`;
    })
    .join('');
}
function turnpoints({ points, h, x }: Paper): string {
  let metres = 0;
  return points
    .slice(1, -1)
    .map((point, i) => {
      metres += distance(points[i]!, point);
      const at = x(metres);
      return (
        `<path d="M${f(at)} 7V${h - 20}" stroke="#fff" stroke-width="1.600" stroke-opacity=".8" stroke-dasharray="1 4" stroke-linecap="round"/>` +
        `<circle cx="${f(at)}" cy="${h - 13}" r="9.500" fill="${light.plan}" stroke="#fff" stroke-width="2"/>` +
        text(at, h - 8.5, String(i + 1), { size: 13, weight: 800, color: '#fff', align: 'middle' })
      );
    })
    .join('');
}
/** The launch with its sock, and the flag at the end. */
function endsArt({ flight: { stretches }, under, w, y }: Paper): string {
  const start = y(under[0]!.ground);
  const end = y(under.at(-1)!.ground);
  const { wind } = stretches[0]!;
  return (
    `<path d="M${EDGE} ${f(start)}v-22" stroke="${INK}" stroke-width="2.200" stroke-linecap="round"/>` +
    (wind ? sock(EDGE, start - 20.5, Math.hypot(...wind), 1, 0.74) : '') +
    `<circle cx="${EDGE}" cy="${f(start)}" r="4.200" fill="#fff" stroke="${light.ink}" stroke-width="2"/>` +
    `<path d="M${w - EDGE} ${f(end)}v-15l-9.500 3 9.500 3.800" stroke="${INK}" stroke-width="1.900" fill="#fff" stroke-linejoin="round"/>`
  );
}
function lineArt(way: Way, { x, y }: Paper): string {
  const path = flownPath(way.map(([metres, z]): Point => [x(metres), y(z)]));
  const line = `d="${path}" fill="none" stroke-linejoin="round" stroke-linecap="round"`;
  return `<path ${line} stroke="#fff" stroke-width="4.600" stroke-opacity=".92"/><path ${line} stroke="${light.plan}" stroke-width="2.500"/>`;
}
function wingArt(way: Way, { x, y }: Paper): string {
  const at = wingOn(way);
  if (!at) return '';
  const [metres, z] = at;
  return `<g transform="translate(${f(x(metres))} ${f(y(z) - 5)}) rotate(6)">${wing(1.12)}</g>`;
}
/** Over the stretch the verdict comes from. */
function worstMark({ flight: { worst }, w, cell, x }: Paper): string {
  if (!worst || worst.verdict === 'ok') return '';
  const left = clamp(x(worst.metres) + cell / 2 - 12, 4, w - 28);
  return `<g transform="translate(${f(left)} 9)">${markSvg(worst.verdict, 24)}</g>`;
}

interface Land {
  readonly points: readonly Pos[];
  readonly relief: Relief;
  readonly zones: readonly Airspace[];
}
const HIGH = 132;
export function routeProfile(flight: Flight, { points, relief, zones }: Land, w: number, h = HIGH): string {
  const paper = paperOf(flight, points, relief, w, h);
  const { under, x, y } = paper;
  const way = flownWay(flight);
  const parts = [
    liftArt(paper, `${Math.round(w)}-${Math.round(h)}`),
    airAlong(under, zones, { x, y, h }),
    cloudArt(paper),
    warnings(paper),
    groundPath(
      under.map(({ metres, ground }): Point => [x(metres), y(ground)]),
      w,
      h
    ),
    lineArt(way, paper),
    turnpoints(paper),
    endsArt(paper),
    wingArt(way, paper),
    worstMark(paper)
  ];
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="The route from the side">${parts.join('')}</svg>`;
}
