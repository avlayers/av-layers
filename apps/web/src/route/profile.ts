/** Route profile: ground, lift, clouds, the flight path with its climbs, and the turnpoints. */
import type { Airspace } from '@av/feed';
import {
  distance,
  isWarning,
  latLon,
  passingAt,
  SAME,
  VERDICTS,
  type Flight,
  type Pos,
  type Relief,
  type Way
} from '@av/pilot';
import { paintClouds, paintLift, paintWinds, shapes, type LiftColumn } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { clamp, f, minBy, mix } from '@av/sky/math';
import { circle, drawing, path, placed, rect, words } from '@av/sky/svg';
import { hatch, markAt, noDataAt } from '@av/ui';
import { NO_BAR, wetOf } from '../core/bar.ts';
import { format } from '../core/format.ts';
import { strainNow } from '../core/limits.ts';
import { heightLines } from '../paint/heights.ts';
import { skySheet } from '../paint/sheet.ts';
import { ticksOn } from '../paint/ticks.ts';
import { weather } from '../paint/weather.ts';
import { wing } from '../paint/wing.ts';
import { airspaceAlong, type Along, type ZoneName } from '../paint/zones.ts';
import { middleOf, reasonAt } from './flight.ts';
import { flownPath } from './way.ts';

type Stretch = Flight['stretches'][number];
interface Paper {
  readonly flight: Flight;
  readonly points: readonly Pos[];
  readonly under: readonly Along[];
  readonly w: number;
  readonly h: number;
  readonly lo: number;
  readonly hi: number;
  x(metres: number): number;
  y(z: number): number;
}
/** Free space left of the start, with the numbers of the heights, and right of the goal, px. */
const LEFT = 46;
const RIGHT = 15;
/** Width of the line in a picture `w` px wide. */
const lineIn = (w: number): number => w - LEFT - RIGHT;
/** The place at a position in a picture `w` px wide, for a route of `metres`. */
export const metresUnder = (x: number, w: number, metres: number): number => clamp((x - LEFT) / lineIn(w)) * metres;
/** Samples of the ground along the line, and at least on each leg. */
const STEPS = 150;
const LEG_STEPS = 4;
function groundUnder(points: readonly Pos[], relief: Relief, metres: number): readonly Along[] {
  let before = 0;
  let ground = 0;
  return points.slice(1).flatMap((to, i) => {
    const from = points[i]!;
    const length = distance(from, to);
    const count = Math.max(LEG_STEPS, Math.round((STEPS * length) / metres));
    const start = before;
    before += length;
    /* the first point of a leg is the last one of the previous leg */
    return Array.from({ length: count + (i ? 0 : 1) }, (_, n): Along => {
      const share = (n + (i ? 1 : 0)) / count;
      const at: Pos = [mix(from[0], to[0], share), mix(from[1], to[1], share)];
      ground = relief.at(...at) ?? ground;
      return { metres: start + length * share, at, ground };
    });
  });
}
/** The picture reaches at least this high, and with high lift this far over it, m. */
const CEILING = { min: 3300, over: 420 };
const CELLAR = 90;
function paperOf(flight: Flight, points: readonly Pos[], relief: Relief, w: number, h: number): Paper {
  const { stretches, metres } = flight;
  const under = groundUnder(points, relief, metres);
  const tops = stretches.map(({ top }) => (top ?? 0) + CEILING.over);
  const hi = Math.max(CEILING.min, ...tops);
  const lo = Math.min(...under.map(({ ground }) => ground)) - CELLAR;
  const wide = lineIn(w);
  return {
    flight,
    points,
    under,
    w,
    h,
    lo,
    hi,
    x: at => LEFT + (at / metres) * wide,
    y: z => h - 5 - ((z - lo) / (hi - lo)) * (h - 10)
  };
}

const endOf = ({ metres, length }: Stretch): number => metres + length;
/** Neighbouring stretches that are alike. */
interface Group<K> {
  readonly key: K;
  readonly first: Stretch;
  readonly last: Stretch;
}
function groupsOf<K>({ flight: { stretches } }: Paper, keyOf: (one: Stretch) => K): readonly Group<K>[] {
  const groups: Group<K>[] = [];
  for (const one of stretches) {
    const key = keyOf(one);
    const before = groups.at(-1);
    if (before?.key === key) groups[groups.length - 1] = { ...before, last: one };
    else groups.push({ key, first: one, last: one });
  }
  return groups;
}
/** Where they are in the picture. The first and the last stretch reach to its edges. */
function boxOf({ flight: { stretches }, w, x }: Paper, { first, last }: Group<unknown>) {
  const left = first === stretches[0] ? 0 : x(first.metres);
  return { x: left, width: (last === stretches.at(-1) ? w : x(endOf(last))) - left };
}
/** Stretches with a forecast, and those without one. */
const known = (paper: Paper): readonly Group<boolean>[] => groupsOf(paper, ({ air }) => air !== null);

/** The stretch at a position in the picture. */
const stretchAt = ({ flight, w }: Paper, x: number): Stretch =>
  passingAt(flight, metresUnder(x, w, flight.metres)).stretch;

/** Rows of the grid that finds the bands of the climb rate. */
const ROWS = 24;
/** The lift along the line. `own` makes ids unique: a picture to share can be on the page twice. */
function liftArt({ flight: { stretches }, w, h, lo, hi, x, y }: Paper, own: string): string {
  /* below the picture where there is none */
  const topOf = ({ ground, top }: Stretch): number =>
    ground === null || top === null ? h + 10 : y(clamp(top, ground, hi - 40));
  const points: readonly shapes.Pt[] = [
    [0, topOf(stretches[0]!)],
    ...stretches.map((one): shapes.Pt => [x(middleOf(one)), topOf(one)]),
    [w, topOf(stretches.at(-1)!)]
  ];
  const ridge = shapes.through(points);
  const columns = stretches.map((one): LiftColumn => ({ x: x(middleOf(one)), mixed: one.air?.lift?.mixed ?? null }));
  /* the first and the last stretch reach to the edges */
  const across = [{ ...columns[0]!, x: 0 }, ...columns, { ...columns.at(-1)!, x: w }];
  return (
    skySheet(`route-sky-${own}`, w, h) +
    paintLift(across, ridge, { id: `route-lift-${own}`, lo, hi, rows: ROWS, y }) +
    path('lift-edge', ridge)
  );
}
/** Width of a piece of rain, px. */
const WET_CELL = 12;
/** Clouds where it is dry, and rain and storms. */
function cloudArt(paper: Paper, own: string): string {
  const { w, h, lo, hi, x, y } = paper;
  const columns = paper.flight.stretches.map(one => ({
    x: x(middleOf(one)),
    air: one.air && !wetOf(one.air.hour) ? one.air : null
  }));
  const frame = { id: `route-cloud-${own}`, left: 0, right: w, y, lo, hi, floor: h, detail: 'card' } as const;
  const cells = Math.round(lineIn(w) / WET_CELL);
  const cell = lineIn(w) / cells;
  const wet = Array.from({ length: cells }, (_, i) => {
    const { air } = stretchAt(paper, LEFT + (i + 0.5) * cell);
    return { ...NO_BAR, sky: wetOf(air?.hour ?? null) };
  });
  return paintClouds(columns, frame) + weather(wet, LEFT, cell, 0, h - 10);
}
/** Only a high picture has wind marks, this far apart, px. */
const WINDS = { high: 180, apart: 44 };
/** The wind on the lines of the heights, above the ground. */
function windArt({ flight: { stretches }, points, under, w, h, lo, hi, x, y }: Paper): string {
  if (h < WINDS.high) return '';
  const count = Math.floor(lineIn(w) / WINDS.apart);
  const columns = Array.from({ length: count }, (_, i) => {
    const { metres, length, air } = stretches[Math.floor(((i + 0.5) * stretches.length) / count)]!;
    return { x: x(metres + length / 2), air };
  });
  const groundAt = (at: number): number => minBy(under, ({ metres }) => Math.abs(x(metres) - at))!.ground;
  return paintWinds(
    columns,
    { y, strain: strainNow() },
    {
      heights: ticksOn(lo, y, lo, hi),
      half: format().halfFeather,
      hasRoom: (at, down) => down < y(groundAt(at)) - MARK_R
    },
    latLon(points[0]!).lat < 0
  );
}
/** Stretches with a warning. */
const warnings = (paper: Paper): string =>
  groupsOf(paper, ({ verdict }) => verdict)
    .filter(({ key }) => isWarning(key))
    .map(group => {
      const [box, data] = [boxOf(paper, group), { verdict: group.key }];
      return rect('warning', { ...box, height: paper.h }, data) + rect('warning-bar', { ...box, height: 5 }, data);
    })
    .join('');
/** Height of the sign over stretches without a forecast, px. */
const BLANK_Y = 44;
const blanks = (paper: Paper, own: string): string =>
  known(paper)
    .filter(({ key }) => !key)
    .map((group, i) => {
      const box = boxOf(paper, group);
      return (
        hatch(`route-blank-${own}-${i}`, { ...box, y: 0, height: paper.h }) +
        noDataAt(box.x + box.width / 2, BLANK_Y, { hold: VERDICTS.unknown })
      );
    })
    .join('');
function turnpoints({ points, h, x }: Paper): string {
  let metres = 0;
  return points
    .slice(1, -1)
    .map((point, i) => {
      metres += distance(points[i]!, point);
      const at = x(metres);
      return (
        path('turn-line', `M${f(at)} 7V${h - 20}`) +
        circle('turn-dot', at, h - 13, 9.5) +
        words('turn-number', at, h - 8.5, String(i + 1), { size: 'sm', anchor: 'middle' })
      );
    })
    .join('');
}
const SOCK = 0.65;
/** The launch with its windsock, and the flag at the end. */
function endsArt({ flight: { stretches }, under, w, y }: Paper): string {
  const start = y(under[0]!.ground);
  const { wind } = stretches[0]!;
  return (
    shapes.windsock(LEFT, start, wind && { speed: wind.speed, side: 'front' }, { scale: SOCK }) +
    shapes.launchDot(LEFT, start, 4.2) +
    placed({ x: w - RIGHT, y: y(under.at(-1)!.ground), side: -1 }, shapes.flag(0, 0))
  );
}
/** The parts of the flight with a forecast. The heights of the others are not known. */
const ways = (paper: Paper): readonly Way[] =>
  known(paper)
    .filter(({ key }) => key)
    .map(({ first, last }) => paper.flight.way.filter(([at]) => at >= first.metres - SAME && at <= endOf(last) + SAME));
function lineArt(way: Way, { x, y }: Paper): string {
  const d = flownPath(way.map(([metres, z]): shapes.Pt => [x(metres), y(z)]));
  return path('route-line halo', d) + path('route-line', d);
}
/** The wing at the start, or where it was moved to, with a line across the picture. Without a forecast there it is on the ground. */
function wingArt({ flight, h, lo, x, y }: Paper, along: number | null): string {
  const metres = along ?? 0;
  const { stretch, z } = passingAt(flight, metres);
  const line = along === null ? '' : path('time-line', `M${f(x(metres))} 0V${h}`);
  return line + placed({ x: x(metres), y: y(z ?? stretch.ground ?? lo) - 5, turn: 6 }, wing(1.12));
}
/** Middle of the mark from the top, and half its size with the space around it, px. */
const MARK_Y = 21;
const MARK_R = 13;
/** Above the place that decides the verdict, clear of the names of airspace. */
function worstMark({ flight, w, x }: Paper, names: readonly ZoneName[]): string {
  const { worst } = flight;
  if (!worst || worst.verdict === 'ok') return '';
  const at = clamp(x(reasonAt(flight, worst)), 16, w - 16);
  const covered = names.filter(
    ({ left, right, top }) => left < at + MARK_R && right > at - MARK_R && top < MARK_Y + MARK_R
  );
  const y = Math.max(MARK_Y, ...covered.map(({ bottom }) => bottom + MARK_R));
  return markAt(worst.verdict, at, y, 'md', { soft: worst.soft });
}

interface Land {
  readonly points: readonly Pos[];
  readonly relief: Relief;
  readonly zones: readonly Airspace[];
}
/** Everything but the wing. */
function sceneArt(paper: Paper, zones: readonly Airspace[]): string {
  const { under, w, h, x, y } = paper;
  const own = `${Math.round(w)}-${Math.round(h)}`;
  const { areas, names } = airspaceAlong(under, zones, { x, y, h });
  return [
    liftArt(paper, own),
    blanks(paper, own),
    areas,
    cloudArt(paper, own),
    windArt(paper),
    warnings(paper),
    shapes.ground(
      under.map(({ metres, ground }): shapes.Pt => [x(metres), y(ground)]),
      w,
      h
    ),
    ...ways(paper).map(way => lineArt(way, paper)),
    turnpoints(paper),
    endsArt(paper),
    heightLines(paper),
    ...names.map(({ art }) => art),
    worstMark(paper, names)
  ].join('');
}
interface Scene {
  readonly paper: Paper;
  readonly art: string;
}
/** The last views. They stay the same while the wing moves. One on the page and one to share have different sizes. */
const scenes = new Cache<string, Scene>(2);
const sceneOf = (flight: Flight, { points, relief, zones }: Land, w: number, h: number): Scene =>
  scenes.of(
    `${w}|${h}`,
    () => {
      const paper = paperOf(flight, points, relief, w, h);
      return { paper, art: sceneArt(paper, zones) };
    },
    [flight, points, relief, zones, format()]
  );
const HIGH = 132;
export const routeProfile = (flight: Flight, land: Land, w: number, h = HIGH): string =>
  drawing('', { width: w, height: h, label: 'Route profile' }, sceneOf(flight, land, w, h).art);
/** The wing for the same picture: at the start, or `along` m from it. */
export const routeWing = (flight: Flight, land: Land, along: number | null, w: number, h = HIGH): string =>
  drawing('wing-over', { width: w, height: h }, wingArt(sceneOf(flight, land, w, h).paper, along));
