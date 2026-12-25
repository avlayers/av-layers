/** The glide from the side: the real ground, the line you fly, what is left at the end, where it gets tight. */
import type { Airspace } from '@av/feed';
import { bearing, signed, step, type Glide, type Pos, type Relief, type Verdict } from '@av/pilot';
import { isStormy, shapes, sock } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { light } from '@av/tokens';
import { markSvg } from '@av/ui';
import { S } from '../core/state.ts';
import { look, U } from '../core/world.ts';
import { airAlong } from '../paint/section.ts';
import { INK, PAPER, skyGradient, text } from '../paint/text.ts';
import { wing } from '../paint/wing.ts';
import { lineTone } from './model.ts';
import type { Start } from './start.ts';

/** Room for the ground beyond the goal, and for the ground behind the start and its grip, px. */
const LEFT = 40;
const RIGHT = 62;
type Step = Glide['steps'][number];
type Point = readonly [x: number, y: number];
interface Paper {
  readonly line: Glide;
  readonly start: Start;
  readonly relief: Relief;
  readonly w: number;
  readonly h: number;
  /** The ground from left to right, beyond both ends. */
  readonly ground: readonly Point[];
  /** What the wing flies before it touches the ground. */
  readonly air: readonly Step[];
  readonly first: Step;
  readonly end: Step;
  x(metres: number): number;
  y(z: number): number;
}
/** Heights of the picture outside of the line itself: over the highest point and under the lowest, shares of the drop and m. */
const OVER = { share: 0.16, leastDrop: 60, more: 40 };
const UNDER = 0.07;
/** Points of the ground behind the start and beyond the goal. */
const BEHIND = 8;
const AHEAD = 5;
function paperOf(line: Glide, start: Start, relief: Relief, w: number, h: number): Paper {
  const { steps, hit } = line;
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
  /* a slope that rises before the wing does ends the glide where it starts */
  const flown = steps.filter(({ z, ground, metres }) => z > ground - 5 && (!hit || metres <= hit.metres));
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
const pathOf = (points: readonly Point[]): string => `M${points.map(([x, y]) => `${f(x)} ${f(y)}`).join('L')}`;
const plain = (metres: number): string => U().height(metres).replace(',', '');

/** The sky, with small heaps where the launch has them. */
function skyArt({ start: { spot }, w, h }: Paper): string {
  const facts = spot && look(spot, S.t).facts;
  const id = `glide-sky-${Math.round(w)}-${Math.round(h)}`;
  const isFair = facts?.air.heap && !isStormy(facts.storm) && !facts.deck;
  const heaps = shapes.cloud(w * 0.12, 26, 31, 13, { seed: 2 }) + shapes.cloud(w * 0.3, 19, 21, 9, { seed: 5 });
  return `<defs>${skyGradient(id)}</defs><rect width="${w}" height="${h}" fill="url(#${id})"/>${isFair ? heaps : ''}`;
}
/** What the straight line to the goal asks for. */
const askedArt = ({ line, first, end, x, y }: Paper): string =>
  `<path d="M${f(x(0))} ${f(y(first.z))}L${f(x(line.metres))} ${f(y(end.ground + S.glide.spare))}" stroke="${INK}" stroke-width="1.700" stroke-dasharray="1.500 5" stroke-linecap="round" stroke-opacity=".75"/>`;
/** The ground, and the air between it and the line. */
function groundArt({ line: { steps }, ground, air, w, h, x, y }: Paper): string {
  const last = air.at(-1)!;
  const above = air.map(({ metres, z }): Point => [x(metres), y(z)]);
  const below = steps.filter(({ metres }) => metres <= last.metres).reverse();
  const between = [...above, ...below.map(one => [x(one.metres), y(one.ground)] as const)];
  const line = pathOf(ground);
  return (
    `<path d="${pathOf(between)}Z" fill="${light.plan}" fill-opacity=".13"/>` +
    `<path d="${line}L${w} ${h}L0 ${h}Z" fill="var(--wm-ground)"/><path d="${line}" fill="none" stroke="#2f4a40" stroke-width="1.400" stroke-opacity=".55" stroke-linejoin="round"/>`
  );
}
/** The sock at the start, the line, and the dot it begins with. */
function lineArt({ start: { spot }, air, first, w, x, y }: Paper): string {
  const wind = spot && look(spot, S.t).facts?.wind;
  const foot = y(first.ground);
  const pole = `<path d="M${w - RIGHT} ${f(foot)}v-24" stroke="${INK}" stroke-width="2.500" stroke-linecap="round"/>`;
  const line = `d="${pathOf(air.map(({ metres, z }): Point => [x(metres), y(z)]))}" fill="none" stroke-linecap="round"`;
  return (
    (wind ? pole + sock(w - RIGHT, foot - 22.5, wind.speed, 1, 0.85) : '') +
    `<path ${line} stroke="#fff" stroke-width="6.500" stroke-opacity=".9"/><path ${line} stroke="${light.plan}" stroke-width="3.600"/>` +
    `<circle cx="${w - RIGHT}" cy="${f(y(first.z))}" r="5" fill="#fff" stroke="${light.ink}" stroke-width="2.400"/>`
  );
}
/** How high it starts: pull it up or down. */
function gripArt({ first, end, w, h, y }: Paper): string {
  const at = clamp(y(first.z), 26, h - 20);
  const arrows = `d="M${w - 21} ${f(at - 6)}l6 -6 6 6M${w - 21} ${f(at + 6)}l6 6 6 -6" fill="none" stroke-linecap="round" stroke-linejoin="round"`;
  const drop = Math.round(Math.max(400, first.z - end.ground));
  return (
    `<g data-slide="glide-start" data-drop="${drop}" role="slider" tabindex="0" aria-label="Height at the start" aria-valuetext="${U().altitude(first.z)}" aria-valuenow="${Math.round(S.glide.extra)}" class="grip">` +
    `<rect x="${w - RIGHT + 8}" width="${RIGHT - 8}" height="${h}" fill="#fff" fill-opacity="0"/>` +
    `<path ${arrows} stroke="#fff" stroke-width="5" stroke-opacity=".7"/><path ${arrows} stroke="${light.ink}" stroke-width="2.400"/></g>`
  );
}
/** The wing hangs a little past the middle of the line, leaned the way it flies. */
const WING_AT = 0.56;
function wingArt({ air, x, y }: Paper): string {
  const at = Math.min(air.length - 1, Math.floor(air.length * WING_AT));
  const here = air[at]!;
  const next = air[Math.min(air.length - 1, at + 2)]!;
  const lean = (Math.atan2(y(next.z) - y(here.z), x(here.metres) - x(next.metres) || 1) * -180) / Math.PI;
  return `<g transform="translate(${f(x(here.metres))} ${f(y(here.z) - 4)}) rotate(${f(clamp(lean, -24, 8))})">${wing(1.15)}</g>`;
}

const TAGS: Readonly<Record<Exclude<Verdict, 'unknown'> | 'plain', readonly [fill: string, ink: string]>> = {
  ok: [light.ok, '#fff'],
  care: [light.care, light.ink],
  no: [light.no, '#fff'],
  plain: [PAPER, INK]
};
const LETTER = 9.8;
/** A number on a pill; square corners say no without a colour. */
function tag(x: number, y: number, words: string, tone: keyof typeof TAGS): string {
  const wide = words.length * LETTER + 12;
  const [fill, ink] = TAGS[tone];
  return (
    `<rect x="${f(x - wide / 2)}" y="${f(y - 15)}" width="${f(wide)}" height="21" rx="${tone === 'no' ? 3 : 7}" fill="${fill}"/>` +
    text(x, y, words, { align: 'middle', size: 16, weight: 780, color: ink })
  );
}
/** Where it touches the ground too early. */
const hitArt = ({ metres, at }: NonNullable<Glide['hit']>, { air, relief, x, y }: Paper): string =>
  `<g transform="translate(${f(x(metres) - 11)} ${f(y(relief.at(...at) ?? air.at(-1)!.ground) - 13)})">${markSvg('no', 22)}</g>`;
/** Lower than this over the ground on the way is worth a number, m. */
const TIGHT = 260;
function toneOfLow({ ok, arrive }: Glide, height: number): keyof typeof TAGS {
  const { spare } = S.glide;
  /* high enough at the goal, and still no way: this ridge is why */
  if (!ok && arrive >= spare) return 'no';
  return height < spare ? 'care' : 'plain';
}
function tightArt({ line, w, h, x, y }: Paper): string {
  const { low, arrive, steps } = line;
  if (!low || low.height >= arrive || low.height >= TIGHT) return '';
  const near = steps.find(({ metres }) => metres >= low.metres)!;
  const at = x(low.metres);
  const foot = y(near.ground);
  const number = tag(clamp(at, 96, w - 74), Math.min(foot + 22, h - 8), plain(low.height), toneOfLow(line, low.height));
  return `<path d="M${f(at)} ${f(y(near.z) + 3)}V${f(foot)}" stroke="${INK}" stroke-width="2"/>${number}`;
}
const flagArt = ({ end, y }: Paper): string =>
  `<path d="M${LEFT} ${f(y(end.ground))}v-17l-11 3.500 11 4.500" stroke="${INK}" stroke-width="2" fill="#fff" stroke-linejoin="round"/>`;
/** The height in hand over the flag. */
function arriveArt({ line, end, y }: Paper): string {
  const words = signed(line.arrive, plain);
  return (
    `<path d="M${LEFT} ${f(y(end.z) + 3)}V${f(y(end.ground) - 18)}" stroke="${light.plan}" stroke-width="2.400" stroke-dasharray="3 3"/>` +
    tag(Math.max(LEFT, words.length * 4.9 + 10), Math.max(20, y(end.z) - 9), words, lineTone(line))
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
  const { hit } = line;
  const parts = [
    skyArt(paper),
    airAlong(line.steps, zones, { x, y, h }),
    askedArt(paper),
    groundArt(paper),
    lineArt(paper),
    gripArt(paper),
    hit ? '' : flagArt(paper),
    wingArt(paper),
    ...(hit ? [hitArt(hit, paper)] : [tightArt(paper), arriveArt(paper)])
  ];
  const says = line.ok ? `arrives ${U().altitude(line.arrive)} above the ground` : 'too low';
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="The glide from the side: ${says}">${parts.join('')}</svg>`;
}
