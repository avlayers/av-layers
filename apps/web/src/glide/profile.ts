/** The glide from the side: the ground, the glide path, its height at the goal, and the lowest place on the way. */
import type { Airspace } from '@av/feed';
import { bearing, signed, step, type Glide, type Pos, type Relief } from '@av/pilot';
import { isStormy, shapes } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { control, drawing, path, placed, rect } from '@av/sky/svg';
import { markAt } from '@av/ui';
import { assess } from '../core/assessment.ts';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { skySheet } from '../paint/sheet.ts';
import { wing } from '../paint/wing.ts';
import { airspaceAlong } from '../paint/zones.ts';
import { lineTone } from './model.ts';
import type { Start } from './start.ts';

/** Width of the ground beyond the goal, and of the ground behind the start with the handle, px. */
const LEFT = 40;
const RIGHT = 62;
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
  x(metres: number): number;
  y(z: number): number;
}
/** Free height above the highest and below the lowest point, as shares of the drop and in m. */
const OVER = { share: 0.16, leastDrop: 60, more: 40 };
const UNDER = 0.07;
/** Points of the ground behind the start and beyond the goal. */
const BEHIND = 8;
const AHEAD = 5;
function paperOf(line: Glide, start: Start, relief: Relief, w: number, h: number): Paper {
  const { steps, contact } = line;
  const first = steps[0]!;
  const end = steps.at(-1)!;
  const scale = (w - LEFT - RIGHT) / (line.metres || 1);
  const x = (metres: number): number => w - RIGHT - metres * scale;
  const groundAt = (at: Pos, unknown: number): number => relief.at(...at) ?? unknown;
  const back = bearing(steps[1]!.at, first.at);
  const onward = bearing(steps.at(-2)!.at, end.at);
  const behind = Array.from({ length: BEHIND }, (_, i) => {
    const px = ((i + 1) / BEHIND) * RIGHT;
    return { x: w - RIGHT + px, z: groundAt(step(first.at, back, px / scale), first.ground) };
  });
  const ahead = Array.from({ length: AHEAD }, (_, i) => {
    const px = ((AHEAD - i) / AHEAD) * LEFT;
    return { x: LEFT - px, z: groundAt(step(end.at, onward, px / scale), end.ground) };
  });
  const peak = Math.max(...steps.map(({ z, ground }) => Math.max(z, ground)), ...behind.map(({ z }) => z));
  const hi = peak + Math.max(OVER.leastDrop, first.z - end.ground) * OVER.share + OVER.more;
  const valley = Math.min(...steps.map(({ ground }) => ground), ...ahead.map(({ z }) => z));
  const lo = valley - (hi - end.ground) * UNDER;
  const y = (z: number): number => h - 6 - ((z - lo) / (hi - lo)) * (h - 16);
  const under = [...steps].reverse().map(({ metres, ground }) => ({ x: x(metres), z: ground }));
  const flown = steps.filter(({ z, ground, metres }) => z > ground - 5 && (!contact || metres <= contact.metres));
  return {
    line,
    start,
    relief,
    w,
    h,
    ground: [...ahead, ...under, ...behind].map(one => [one.x, y(one.z)] as const),
    air: flown.length ? flown : [first],
    first,
    end,
    x,
    y
  };
}
const plain = (metres: number): string => format().height(metres).replace(',', '');

/** The sky, with cumulus if the launch has them. */
function skyArt({ start: { spot }, w, h }: Paper): string {
  const facts = spot && assess(spot, S.t).facts;
  const isFair = facts?.air.thermalCloud && !isStormy(facts.storm) && !facts.deck;
  const clouds = shapes.cloud(w * 0.12, 26, 31, 13, { seed: 2 }) + shapes.cloud(w * 0.3, 19, 21, 9, { seed: 5 });
  return skySheet(`glide-sky-${Math.round(w)}-${Math.round(h)}`, w, h) + (isFair ? clouds : '');
}
/** The straight line to the goal. */
const directArt = ({ line, first, end, x, y }: Paper): string =>
  path('direct-line', `M${f(x(0))} ${f(y(first.z))}L${f(x(line.metres))} ${f(y(end.ground + S.glide.goalHeight))}`);
/** The ground, and the air between it and the path. */
function groundArt({ line: { steps }, ground, air, w, h, x, y }: Paper): string {
  const last = air.at(-1)!;
  const above = air.map(({ metres, z }): shapes.Pt => [x(metres), y(z)]);
  const below = steps.filter(({ metres }) => metres <= last.metres).reverse();
  const between = [...above, ...below.map(one => [x(one.metres), y(one.ground)] as const)];
  return path('glide-air', `${shapes.polyline(between)}Z`) + shapes.ground(ground, w, h);
}
const SOCK = 0.72;
/** The launch with its windsock, and the path. */
function lineArt({ start: { spot }, air, first, w, x, y }: Paper): string {
  const wind = spot && assess(spot, S.t).facts?.wind;
  const d = shapes.polyline(air.map(({ metres, z }): shapes.Pt => [x(metres), y(z)]));
  return (
    (wind ? shapes.windsock(w - RIGHT, y(first.ground), { speed: wind.speed, side: 1 }, { scale: SOCK }) : '') +
    path('flight-line halo', d) +
    path('flight-line', d) +
    shapes.launchDot(w - RIGHT, y(first.z))
  );
}
/** The handle for the height at the start. */
function handleArt({ first, end, w, h, y }: Paper): string {
  const at = clamp(y(first.z), 26, h - 20);
  const arrows = `M${w - 21} ${f(at - 6)}l6 -6 6 6M${w - 21} ${f(at + 6)}l6 6 6 -6`;
  const drop = Math.round(Math.max(400, first.z - end.ground));
  const area = rect('touch', { x: w - RIGHT + 8, width: RIGHT - 8, height: h });
  const value = {
    label: 'Height at the start',
    now: Math.round(S.glide.startHeight),
    text: format().altitude(first.z)
  };
  const is = { slide: 'glide-start', drop: String(drop) };
  return control('grip', area + path('handle halo', arrows) + path('handle', arrows), value, is);
}
/** Position of the wing on the path. */
const WING_AT = 0.56;
function wingArt({ air, x, y }: Paper): string {
  const at = Math.min(air.length - 1, Math.floor(air.length * WING_AT));
  const here = air[at]!;
  const next = air[Math.min(air.length - 1, at + 2)]!;
  const lean = (Math.atan2(y(next.z) - y(here.z), x(here.metres) - x(next.metres) || 1) * -180) / Math.PI;
  return placed({ x: x(here.metres), y: y(here.z) - 4, turn: clamp(lean, -24, 8) }, wing(1.15));
}

type Tone = shapes.PlateLook['verdict'];
/** A number on a plate, centred on `x`. */
const tag = (x: number, y: number, text: string, verdict: Tone): string =>
  shapes.plate(x - shapes.plateWidth(text, { size: 'lg' }) / 2, y, text, { size: 'lg', verdict });
/** Where the path meets the ground before the goal. */
const hitArt = ({ metres, at }: NonNullable<Glide['contact']>, { air, relief, x, y }: Paper): string =>
  markAt('no', x(metres), y(relief.at(...at) ?? air.at(-1)!.ground) - 2);
/** The lowest place on the way has a number if it is lower than this above the ground, m. */
const TIGHT = 260;
function toneOfLow({ ok, arrivalHeight }: Glide, height: number): Tone {
  const { goalHeight } = S.glide;
  /* high enough at the goal and still not possible: this place is the reason */
  if (!ok && arrivalHeight >= goalHeight) return 'no';
  return height < goalHeight ? 'care' : null;
}
function tightArt({ line, w, h, x, y }: Paper): string {
  const { lowest, arrivalHeight, steps } = line;
  if (!lowest || lowest.height >= arrivalHeight || lowest.height >= TIGHT) return '';
  const near = steps.find(({ metres }) => metres >= lowest.metres)!;
  const at = x(lowest.metres);
  const foot = y(near.ground);
  const number = tag(
    clamp(at, 96, w - 74),
    Math.min(foot + 22, h - 8),
    plain(lowest.height),
    toneOfLow(line, lowest.height)
  );
  return path('height-line', `M${f(at)} ${f(y(near.z) + 3)}V${f(foot)}`) + number;
}
const flagArt = ({ end, y }: Paper): string => placed({ x: LEFT, y: y(end.ground), side: -1 }, shapes.flag(0, 0));
/** The height above the goal. */
function arriveArt({ line, end, y }: Paper): string {
  const text = signed(line.arrivalHeight, plain);
  const x = Math.max(LEFT, shapes.plateWidth(text, { size: 'lg' }) / 2 + 4);
  return (
    path('arrival-line', `M${LEFT} ${f(y(end.z) + 3)}V${f(y(end.ground) - 18)}`) +
    tag(x, Math.max(20, y(end.z) - 9), text, lineTone(line))
  );
}

interface Land {
  readonly start: Start;
  readonly relief: Relief;
  readonly zones: readonly Airspace[];
}
export function glideProfile(line: Glide, { start, relief, zones }: Land, w: number, h: number): string {
  const paper = paperOf(line, start, relief, w, h);
  const { x, y } = paper;
  const { contact } = line;
  const parts = [
    skyArt(paper),
    airspaceAlong(line.steps, zones, { x, y, h }),
    directArt(paper),
    groundArt(paper),
    lineArt(paper),
    handleArt(paper),
    contact ? '' : flagArt(paper),
    wingArt(paper),
    ...(contact ? [hitArt(contact, paper)] : [tightArt(paper), arriveArt(paper)])
  ];
  const result = line.ok ? `arrives ${format().altitude(line.arrivalHeight)} above the ground` : 'too low';
  return drawing('cut', { width: w, height: h, label: `The glide from the side: ${result}` }, parts.join(''));
}
