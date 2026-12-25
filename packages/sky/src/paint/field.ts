/**
 * Flat ground: a tow strip, a landing field, any spot in a valley. There is no slope to show, so the picture is the
 * first few hundred metres of air, with the wind at each height on the way up.
 */
import type { Place } from '../hour.ts';
import { INK } from '../ink.ts';
import { clamp, f } from '../math.ts';
import { jump, windAt, type Air } from '../read/index.ts';
import { RULES } from '../rules.ts';
import {
  arrow,
  bolt,
  cloud,
  fall,
  flake,
  fog,
  ladder,
  layer,
  LINE,
  rooms,
  smoke,
  stormCeiling
} from '../shapes/index.ts';
import { strain, type Limits } from '../strain.ts';
import { liftInk, liftTone } from '../tones.ts';
import { isTall } from './now/geo.ts';
import { sock, type NowFrame } from './now/index.ts';
import { lightOf, type Light } from './now/scene.ts';

interface FieldFrame extends NowFrame {
  /** Heights above the ground that get a number. */
  readonly rungs?: readonly number[];
  /** The number of a rung: metres above the ground, where `height` takes metres above the sea. */
  readonly rung?: (metres: number) => string;
  /** Draw the winch, the line and the wing going up. */
  readonly tow?: boolean;
  /** The wing that is drawn, from the host's own set. */
  readonly wing?: string;
}
interface Field extends Light {
  readonly air: Air;
  readonly place: Place;
  readonly frame: FieldFrame;
  /** The ground: metres above the sea, and on paper. */
  readonly ground: number;
  readonly foot: number;
  /** Highest metres above the ground that the picture shows. */
  readonly roof: number;
  readonly rungs: readonly number[];
  /** Metres above the ground, on paper: the lowest hundred get the most room. */
  readonly y: (metres: number) => number;
}
function fieldOf(air: Air, place: Place, frame: FieldFrame): Field {
  const tall = isTall(frame.h);
  const foot = frame.h - (tall ? 26 : 11);
  const roof = tall ? 1200 : 560;
  return {
    ...lightOf(air, place),
    air,
    place,
    frame,
    ground: place.launch,
    foot,
    roof,
    rungs: frame.rungs ?? (tall ? [1000, 700, 500, 300, 150, 50] : [500, 300, 150, 50]),
    y: metres => foot - 2 - clamp(metres / roof, 0, 1.4) ** 0.82 * (foot - 14)
  };
}

interface TextLook {
  readonly size?: number;
  readonly anchor?: 'start' | 'middle' | 'end';
  readonly weight?: number;
  readonly ink?: string;
  /** On a surface of its own, without a halo. */
  readonly plain?: boolean;
}
const text = (
  { ink: own, paper }: Field,
  x: number,
  y: number,
  words: string,
  { size = 14, anchor = 'start', weight = 680, ink = own, plain = false }: TextLook = {}
): string =>
  `<text x="${f(x)}" y="${f(y)}" font-size="${size}" font-weight="${weight}" fill="${ink}" text-anchor="${anchor}" letter-spacing="-.2"${plain ? '' : ` stroke="${paper}" stroke-width="3.5" stroke-opacity=".7" paint-order="stroke" stroke-linejoin="round"`}>${words}</text>`;

function backdrop({ frame: { id, w, h }, foot, night, storm, dark }: Field): string {
  const lit = storm ? [INK.stormTop, INK.stormLow] : [INK.skyTop, INK.skyLow];
  const [top, low] = night ? [INK.night, INK.nightLow] : lit;
  const sky = `<defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${low}"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#${id})"/>`;
  if (dark) return sky;
  return `${sky}<path d="M0 ${foot}V${f(foot - 9)}c30-9 60-3 92-10s58-1 88 3 60-10 94-6 70-4 ${w - 274} 2V${foot}z" fill="${INK.hill}" fill-opacity=".24"/>`;
}
const lids = ({ air, ground, roof, foot, y, frame: { id, w } }: Field): string =>
  air.lids
    .map(({ lo, hi, gain, onGround }, n) => {
      const height = (onGround ? hi : lo) - ground;
      if (height > roof || height < 20) return '';
      const at = y(height);
      const strength = clamp(gain / 4, 0.25, 1);
      return `<defs><linearGradient id="${id}q${n}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${onGround ? INK.coldPool : INK.smoke}" stop-opacity="${f(0.2 + 0.3 * strength)}"/><stop offset="1" stop-color="${INK.coldPool}" stop-opacity="${onGround ? 0.14 : 0}"/></linearGradient></defs><rect y="${f(at)}" width="${w}" height="${f(onGround ? foot - at : 24)}" fill="url(#${id}q${n})"/><path d="M0 ${f(at)}H${w}" stroke="${INK.lid}" stroke-width="${f(1.6 + 1.8 * strength)}"/>`;
    })
    .join('');

/** A closed layer with its base, or two small clouds with theirs. */
function clouds(field: Field): string {
  const { air, storm, ground, y, frame } = field;
  const { id, w } = frame;
  const low = air.decks.find(({ level, cover }) => level === 'low' && cover > 0.3);
  if (low) {
    if (low.lo - ground >= 2500) return '';
    const base = Math.max(16, y(low.lo - ground));
    const across = (at: number) => [[-8, at] as const, [w + 8, at] as const];
    return (
      layer(across(-9), across(base), { id: `${id}d`, bump: 30, dark: 0.5 }) +
      text(field, w * 0.2, base - 6, frame.height(low.lo), {
        anchor: 'middle',
        weight: 740,
        ink: INK.white,
        plain: true
      })
    );
  }
  if (storm || !air.heap) return '';
  const puffs = cloud(w * 0.24, 25, 42, 19, { seed: 1 }) + cloud(w * 0.6, 17, 30, 13, { seed: 2 });
  if (frame.bare) return puffs;
  return puffs + text(field, w * 0.24, 40, frame.height(air.heap.lo), { anchor: 'middle', weight: 740 });
}
const airspace = ({ place, y, ground, roof, frame: { w } }: Field): string =>
  rooms(place.airspace, z => y(z - ground), w, ground, ground + roof);
function rungs(field: Field): string {
  const { y, frame, ink, dark } = field;
  const say = frame.rung ?? frame.height;
  const look = { size: 13.5, weight: 660, ink: dark ? INK.white : INK.inkSoft };
  return field.rungs
    .map(
      metres =>
        `<path d="M44 ${f(y(metres))}H${frame.w - 70}" stroke="${ink}" stroke-opacity=".2" stroke-width="1.3" stroke-dasharray="1 5" stroke-linecap="round"/>${frame.bare ? '' : text(field, 12, y(metres) + 5, say(metres), look)}`
    )
    .join('');
}

/** The field itself, with the winch and its line on a tow strip. */
function strip({ frame, foot, roof, y, ink }: Field): string {
  const { w, h, tow, wing } = frame;
  const winch = w * 0.74;
  const glider = { x: w * 0.43, y: y(Math.min(470, roof * 0.84)) };
  const line = tow
    ? `<path d="M${f(winch)} ${foot - 6}Q${f(w * 0.57)} ${f(foot - 14)} ${f(glider.x + 1)} ${f(glider.y + 11)}" fill="none" stroke="${ink}" stroke-width="1.7"/>`
    : '';
  const grass = `<path d="M0 ${foot}c60-4 130 3 200 1s130-3 ${w - 200} 0V${h}H0z" fill="${INK.hill}" stroke="${INK.hillEdge}" stroke-width="1.3" stroke-opacity=".55"/>`;
  if (!tow) return line + grass;
  const machine = `<g transform="translate(${f(winch)} ${foot})"><path d="M-3 -9h20v8h-20zM17 -6h7l3 3v2H17z" fill="${INK.front}" stroke="${INK.white}" stroke-width="1.2" stroke-linejoin="round"/><circle cx="3" r="3" fill="${INK.deep}" stroke="${INK.white}"/><circle cx="20" r="3" fill="${INK.deep}" stroke="${INK.white}"/><circle cx="1" cy="-9" r="4.5" fill="${INK.white}" stroke="${INK.deep}" stroke-width="2"/></g>`;
  return `${line}${grass}${machine}${wing ? `<g transform="translate(${f(glider.x)} ${f(glider.y + 2)})">${wing}</g>` : ''}`;
}
const DEGREES = 57.3;
/** Wind over the field, with the way it blows on paper: 1 to the right, -1 to the left. */
function windOver({ air, ground }: Field) {
  const wind = windAt(air.hour, ground + 50);
  return wind && { speed: wind.speed, way: Math.sin(wind.from / DEGREES) > 0 ? (-1 as const) : (1 as const) };
}
function chimney(field: Field): string {
  const { air, frame, dark, foot, y, ground } = field;
  if (frame.tow || dark || air.fog !== null) return '';
  const held = air.lids.filter(({ onGround }) => onGround).map(({ hi }) => hi);
  const wind = windOver(field);
  return smoke(
    frame.w * 0.56,
    foot + 1,
    held.length ? y(Math.max(...held) - ground) : null,
    wind ? (wind.way * wind.speed) / 6 : 0
  );
}
function climbs(field: Field): string {
  const { air, storm, frame, foot, dark } = field;
  const { lift } = air;
  if (!lift || storm) return '';
  const top = 30;
  const rung = { half: 7, rise: 6, step: 11 };
  const x = frame.w * (frame.tow ? 0.62 : 0.4);
  const room = Math.max(0, Math.ceil((foot - 16 - top) / rung.step));
  const count = Math.min(clamp(Math.round(lift.climb), 1, 7), room);
  const arrows = `<path d="${ladder(x, top, count, rung)}" ${LINE} stroke="${lift.climb < 1.6 ? INK.liftWeak : liftTone(lift.climb)}" stroke-width="3.2"/>`;
  if (frame.bare) return arrows;
  const ink = liftInk(lift.climb, dark || !!frame.night);
  return arrows + text(field, x, 18, frame.height(lift.top), { anchor: 'middle', weight: 740, ink });
}
function windsock(field: Field): string {
  const wind = windOver(field);
  const { foot, ink } = field;
  if (!wind) return '';
  return `<path d="M76 ${foot}v-30" stroke="${ink}" stroke-width="2.6" stroke-linecap="round"/>${sock(76, foot - 28, wind.speed, wind.way, 0.95)}`;
}
function fogs({ air, y, ground, frame: { id, w, h } }: Field): string {
  if (air.fog === null) return '';
  const top = y(air.fog - ground);
  const line = [[-6, top] as const, [w / 2, top + 1] as const, [w + 6, top] as const];
  return fog(line, h + 2, `${id}f`);
}
const thunder = ({ storm, frame: { w } }: Field): string => (storm ? stormCeiling(w) + bolt(w * 0.32, 48, 3) : '');
function falling({ air: { wet }, storm, foot, y, ground, frame: { w } }: Field): string {
  if (!wet && !storm) return '';
  return fall(8, w + 10, 28, foot, {
    kind: wet?.kind ?? 'rain',
    rate: wet?.rate ?? 3,
    melt: wet?.melts ? y(wet.melts - ground) : null,
    light: storm,
    gap: 15
  });
}
function freezing({ air: { freeze }, ground, roof, y, dark, frame: { w } }: Field): string {
  if (freeze === null || freeze - ground >= roof) return '';
  if (freeze <= ground + 60) return flake(w * 0.5, 14, 6.5, dark ? INK.iceNight : INK.ice);
  const at = y(freeze - ground);
  return `<path d="M44 ${f(at)}H${w - 74}" stroke="${INK.ice}" stroke-width="1.7" stroke-dasharray=".5 5" stroke-linecap="round"/>${flake(52, at, 6)}`;
}
/** Wind that changes across the tow line. */
const change = ({ air, ground, y, frame: { w } }: Field): string =>
  (jump(air.hour, ground) ?? 0) > RULES.towJump
    ? `<path d="M${w - 74} ${f(y(300))}V${f(y(50))}" stroke="${INK.careFill}" stroke-width="6" stroke-linecap="round"/>`
    : '';

const PLATES = {
  no: { fill: INK.no, ink: INK.white },
  care: { fill: INK.careFill, ink: INK.deep },
  ok: { fill: INK.paper, ink: INK.ink }
} as const;
function plateOf(speed: number, { wind, most }: Limits): keyof typeof PLATES {
  const strained = strain(speed, wind, most);
  if (strained > RULES.farOver) return 'no';
  return strained > RULES.over ? 'care' : 'ok';
}
/** The wind at every rung, on a plate in the colour of the pilot's limits. */
function winds(field: Field): string {
  const { air, ground, y, frame } = field;
  const { w, limits, speed, bare } = frame;
  if (bare) return '';
  return field.rungs
    .map(metres => {
      const at = y(metres);
      const wind = windAt(air.hour, ground + metres);
      if (!wind) return text(field, w - 34, at + 5, '?', { anchor: 'middle' });
      const kind = plateOf(wind.speed, limits);
      const { fill, ink } = PLATES[kind];
      const plate = `<rect x="${w - 59}" y="${f(at - 10.5)}" width="49" height="21" rx="10.5" fill="${fill}" fill-opacity="${kind === 'ok' ? 0.94 : 1}"/>`;
      const number = text(field, w - 19, at + 5.3, speed(wind.speed), {
        anchor: 'end',
        size: 15,
        weight: 780,
        ink,
        plain: true
      });
      return plate + arrow(w - 46, at, wind, ink, 0.95) + number;
    })
    .join('');
}

/** From the back to the front. */
const LAYERS: readonly ((field: Field) => string)[] = [
  backdrop,
  lids,
  clouds,
  airspace,
  rungs,
  strip,
  chimney,
  climbs,
  windsock,
  fogs,
  thunder,
  falling,
  freezing,
  change,
  winds
];
export function paintField(air: Air, place: Place, frame: FieldFrame): string {
  const field = fieldOf(air, place, frame);
  return LAYERS.map(paint => paint(field)).join('');
}
