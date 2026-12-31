/** Glide profile: the ground, the glide path, its height at the goal, and the lowest place on the way. */
import type { Airspace } from '@av/feed';
import {
  bearing,
  flownSteps,
  GLIDE_RANGES,
  glidingAt,
  signed,
  step,
  type Glide,
  type Pos,
  type Relief
} from '@av/pilot';
import { isStormy } from '@av/air';
import { shapes } from '@av/sky';
import { Cache } from '@av/air/cache';
import { clamp, f } from '@av/air/math';
import { control, drawing, path, placed, rect } from '@av/sky/svg';
import { markAt } from '@av/ui';
import { assess } from '../core/assessment.ts';
import { fullHour } from '../core/clock.ts';
import { dataVersion } from '../core/feed.ts';
import { format } from '../core/format.ts';
import { glideWing, S } from '../core/state.ts';
import { heightLines } from '../paint/heights.ts';
import { skySheet } from '../paint/sheet.ts';
import { wing } from '../paint/wing.ts';
import { airspaceAlong } from '../paint/zones.ts';
import { lineTone, lowPlace } from './model.ts';
import type { Start } from './start.ts';
import { arrivalText } from './texts.ts';

/** Width of the ground behind the start, with the handle, and of the ground beyond the goal, px. */
const LEFT = 62;
const RIGHT = 40;
/** The place at a position in a picture `w` px wide, for a glide of `metres`. */
export const metresUnder = (x: number, w: number, metres: number): number =>
  clamp((x - LEFT) / (w - LEFT - RIGHT)) * metres;
type Step = Glide['steps'][number];
interface Paper {
  readonly line: Glide;
  readonly start: Start;
  readonly relief: Relief;
  readonly w: number;
  readonly h: number;
  /** From the left to the right edge. */
  readonly ground: readonly shapes.Pt[];
  /** The path up to where it meets the ground. */
  readonly air: readonly Step[];
  readonly first: Step;
  readonly end: Step;
  readonly lo: number;
  readonly hi: number;
  x(metres: number): number;
  y(z: number): number;
}
/** Free height above the highest and below the lowest point, as shares of the drop and in m. */
const OVER = { share: 0.16, leastDrop: 60, more: 40 };
const UNDER = 0.07;
/** Points of the ground behind the start and beyond the goal. */
const BEHIND = 8;
const AHEAD = 5;
/** The path ends where it is this far below the ground of the picture, m. */
const GRAZES = 5;
function paperOf(line: Glide, start: Start, relief: Relief, w: number, h: number): Paper {
  const { steps } = line;
  const first = steps[0]!;
  const end = steps.at(-1)!;
  const scale = (w - LEFT - RIGHT) / (line.metres || 1);
  const x = (metres: number): number => LEFT + metres * scale;
  const groundAt = (at: Pos, unknown: number): number => relief.at(...at) ?? unknown;
  const back = bearing(steps[1]!.at, first.at);
  const onward = bearing(steps.at(-2)!.at, end.at);
  const behind = Array.from({ length: BEHIND }, (_, i) => {
    const px = ((BEHIND - i) / BEHIND) * LEFT;
    return { x: LEFT - px, z: groundAt(step(first.at, back, px / scale), first.ground) };
  });
  const ahead = Array.from({ length: AHEAD }, (_, i) => {
    const px = ((i + 1) / AHEAD) * RIGHT;
    return { x: w - RIGHT + px, z: groundAt(step(end.at, onward, px / scale), end.ground) };
  });
  const peak = Math.max(...steps.map(({ z, ground }) => Math.max(z, ground)), ...behind.map(({ z }) => z));
  const hi = peak + Math.max(OVER.leastDrop, first.z - end.ground) * OVER.share + OVER.more;
  const valley = Math.min(...steps.map(({ ground }) => ground), ...ahead.map(({ z }) => z));
  const lo = valley - (hi - end.ground) * UNDER;
  const y = (z: number): number => h - 6 - ((z - lo) / (hi - lo)) * (h - 16);
  const under = steps.map(({ metres, ground }) => ({ x: x(metres), z: ground }));
  const flown = flownSteps(line, GRAZES);
  return {
    line,
    start,
    relief,
    w,
    h,
    ground: [...behind, ...under, ...ahead].map(one => [one.x, y(one.z)] as const),
    air: flown.length ? flown : [first],
    first,
    end,
    lo,
    hi,
    x,
    y
  };
}
/** Where the cumulus are, as shares of the width. */
const CUMULUS = [0.14, 0.38, 0.62, 0.86];
/** The sky, with the cumulus of the launch if their base is in the picture. */
function skyArt({ start: { spot }, w, h, hi, y }: Paper): string {
  const facts = spot && assess(spot, S.t).facts;
  const base = facts && !isStormy(facts.storm) && !facts.deck ? facts.air.thermalCloud?.lo : undefined;
  const clouds = base === undefined || base > hi ? [] : CUMULUS.map(at => shapes.cloud(w * at, y(base), 27, 12));
  return skySheet(`glide-sky-${Math.round(w)}-${Math.round(h)}`, w, h) + clouds.join('');
}
/** The straight line to the goal. */
const directArt = ({ line, first, end, x, y }: Paper): string =>
  path(
    'direct-line',
    `M${f(x(0))} ${f(y(first.z))}L${f(x(line.metres))} ${f(y(end.ground + glideWing(S).goalHeight))}`
  );
/** The ground, and the air between it and the path. */
function groundArt({ line: { steps, hasWind }, ground, air, w, h, x, y }: Paper): string {
  const terrain = shapes.ground(ground, w, h);
  if (!hasWind) return terrain;
  const last = air.at(-1)!;
  const above = air.map(({ metres, z }): shapes.Pt => [x(metres), y(z)]);
  const below = steps.filter(({ metres }) => metres <= last.metres).reverse();
  const between = [...above, ...below.map(one => [x(one.metres), y(one.ground)] as const)];
  return path('glide-air', `${shapes.polyline(between)}Z`) + terrain;
}
const SOCK = 0.72;
/** The launch with its windsock, and the path. */
function lineArt({ line: { hasWind }, start: { spot }, air, first, x, y }: Paper): string {
  const wind = spot && assess(spot, S.t).facts?.wind;
  const d = hasWind ? shapes.polyline(air.map(({ metres, z }): shapes.Pt => [x(metres), y(z)])) : '';
  return (
    (wind ? shapes.windsock(LEFT, y(first.ground), { speed: wind.speed, side: 'front' }, { scale: SOCK }) : '') +
    (d ? path('flight-line halo', d) + path('flight-line', d) : '') +
    shapes.launchDot(LEFT, y(first.z))
  );
}
/** The handle for the height at the start. */
function handleArt({ first, end, h, y }: Paper): string {
  const at = clamp(y(first.z), 26, h - 20);
  const arrows = `M9 ${f(at - 6)}l6 -6 6 6M9 ${f(at + 6)}l6 6 6 -6`;
  const drop = Math.round(Math.max(400, first.z - end.ground));
  const area = rect('touch', { width: LEFT - 24, height: h });
  const value = {
    label: 'Start height',
    now: Math.round(S.glide.startHeight),
    range: GLIDE_RANGES.start,
    text: format().altitude(first.z)
  };
  const is = { slide: 'glide-start', drop: String(drop) };
  return control('grip', area + path('handle halo', arrows) + path('handle', arrows), value, is);
}
/** The wing on the path, with a line down to the ground. */
function wingArt({ line, x, y }: Paper, along: number): string {
  const { metres, z, ground } = glidingAt(line, line.hasWind ? along : 0);
  const at = f(x(metres));
  return (
    (metres > 0 && z > ground ? path('height-line', `M${at} ${f(y(z) + 6)}V${f(y(ground))}`) : '') +
    placed({ x: +at, y: y(Math.max(z, ground)) - 4 }, wing(1.15))
  );
}

type Tone = shapes.PlateLook['verdict'];
/** A number on a plate, centred on `x`. */
const tag = (x: number, y: number, text: string, verdict: Tone): string =>
  shapes.plate(x - shapes.plateWidth(text, { size: 'lg' }) / 2, y, text, { size: 'lg', verdict });
/** Where the path meets the ground before the goal. */
const hitArt = ({ metres, at }: NonNullable<Glide['contact']>, { air, relief, x, y }: Paper): string =>
  markAt('no', x(metres), y(relief.at(...at) ?? air.at(-1)!.ground) - 2);
function lowPlaceArt({ line, w, h, x, y }: Paper): string {
  const place = lowPlace(line);
  if (!place) return '';
  const near = line.steps.find(({ metres }) => metres >= place.metres)!;
  const at = x(place.metres);
  const foot = y(near.ground);
  const number = tag(clamp(at, 74, w - 96), Math.min(foot + 22, h - 8), format().height(place.height), place.verdict);
  return path('height-line', `M${f(at)} ${f(y(near.z) + 3)}V${f(foot)}`) + number;
}
const flagArt = ({ end, w, y }: Paper): string => shapes.flag(w - RIGHT, y(end.ground));
/** The height above the goal. */
function arriveArt({ line, end, w, y }: Paper): string {
  if (line.stoppedAt !== null) return '';
  const text = signed(line.arrivalHeight, format().height);
  const x = Math.min(w - RIGHT, w - shapes.plateWidth(text, { size: 'lg' }) / 2 - 4);
  return (
    path('arrival-line', `M${w - RIGHT} ${f(y(end.z) + 3)}V${f(y(end.ground) - 18)}`) +
    tag(x, Math.max(20, y(end.z) - 9), text, lineTone(line))
  );
}

interface Land {
  readonly start: Start;
  readonly relief: Relief;
  readonly zones: readonly Airspace[];
}
interface Look {
  /** Distance of the wing from the start, m. When omitted, only the static profile is drawn. */
  readonly along?: number;
  /** The height at the start can be dragged. */
  readonly hasHandle?: boolean;
}
/** Everything but the wing. */
function sceneArt(paper: Paper, zones: readonly Airspace[], hasHandle: boolean): string {
  const { line } = paper;
  const { contact, hasWind } = line;
  const { areas, names } = airspaceAlong(line.steps, zones, paper);
  let end: readonly string[] = [];
  if (hasWind) end = contact ? [hitArt(contact, paper)] : [lowPlaceArt(paper), arriveArt(paper)];
  return [
    skyArt(paper),
    areas,
    directArt(paper),
    groundArt(paper),
    lineArt(paper),
    hasHandle ? handleArt(paper) : '',
    hasWind && contact ? '' : flagArt(paper),
    heightLines(paper),
    ...names.map(({ art }) => art),
    ...end
  ].join('');
}
interface Scene {
  readonly paper: Paper;
  readonly art: string;
  readonly svg: string;
}
const framed = (line: Glide, w: number, h: number, art: string): string =>
  drawing('', { width: w, height: h, label: `Glide profile${line.hasWind ? `: ${arrivalText(line)}` : ''}` }, art);
/** The last views. They stay the same while the wing moves. One on the page and one to share have different sizes. */
const scenes = new Cache<string, Scene>(2);
const sceneOf = (line: Glide, { start, relief, zones }: Land, w: number, h: number, hasHandle: boolean): Scene =>
  scenes.of(
    `${w}|${h}|${hasHandle}`,
    () => {
      const paper = paperOf(line, start, relief, w, h);
      const art = sceneArt(paper, zones, hasHandle);
      return { paper, art, svg: framed(line, w, h, art) };
    },
    [
      line,
      start.at[0],
      start.at[1],
      start.alt,
      start.ground,
      start.spot?.id,
      start.spot?.alt,
      start.isInAir,
      relief,
      zones,
      format(),
      S.glide.startHeight,
      glideWing(S).goalHeight,
      dataVersion(),
      fullHour(S.t),
      S.model
    ]
  );
export function glideProfile(
  line: Glide,
  land: Land,
  w: number,
  h: number,
  { along, hasHandle = true }: Look = {}
): string {
  const scene = sceneOf(line, land, w, h, hasHandle);
  if (along === undefined) return scene.svg;
  return framed(line, w, h, scene.art + wingArt(scene.paper, along));
}
/** The wing for the same picture, `along` m from the start. */
export const glideWingArt = (line: Glide, land: Land, along: number, w: number, h: number): string =>
  drawing('wing-over', { width: w, height: h }, wingArt(sceneOf(line, land, w, h, true).paper, along));
