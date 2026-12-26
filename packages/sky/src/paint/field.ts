/** One hour over flat ground: the air above a tow strip or a landing field, with the wind at each height. */
import type { Place } from '../hour.ts';
import { clamp, f } from '../math.ts';
import { windAt, type Air, type Deck } from '../read/index.ts';
import { RULES } from '../rules.ts';
import {
  airspace,
  arrow,
  bolt,
  climbArrows,
  cloud,
  fall,
  flake,
  flat,
  fog,
  inversion,
  layer,
  smoke,
  stormCeiling,
  windsock,
  type Pt
} from '../shapes/index.ts';
import { verdictOf } from '../strain.ts';
import { circle, group, path, placed, rect, words } from '../svg.ts';
import { haze, unknownCloud } from './now/before.ts';
import { backdrop } from './now/behind.ts';
import { isTall } from './now/geo.ts';
import type { NowFrame } from './now/index.ts';
import { UNKNOWN } from './now/rooms.ts';
import { launchWindOf, liftNumber, lightOf, part, windNumber, type LaunchWind, type Light } from './now/scene.ts';

interface FieldFrame extends NowFrame {
  /** Heights above the ground with a line and a number, m. */
  readonly rungs?: readonly number[];
  /** The number of a rung. `height` takes metres above the sea, this one metres above the ground. */
  readonly rung?: (metres: number) => string;
  /** With a winch, a tow line and a wing on it. */
  readonly tow?: boolean;
  readonly wing?: string;
}
interface Field extends Light {
  readonly air: Air;
  readonly place: Place;
  readonly frame: FieldFrame;
  /** The ground, m above the sea and px. */
  readonly ground: number;
  readonly foot: number;
  /** Upper edge of the picture, m above the ground. */
  readonly roof: number;
  readonly rungs: readonly number[];
  /** Tows are into the wind, so in the picture it blows from the winch on the right. */
  readonly wind: LaunchWind;
  /** Metres above the ground to px. The lowest hundred have the most room. */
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
    wind: launchWindOf(air, place, frame),
    y: metres => foot - 2 - clamp(metres / roof, 0, 1.4) ** 0.82 * (foot - 14)
  };
}
const across = (w: number, y: number): readonly Pt[] => flat(-8, w + 8, y);

const horizon = ({ frame: { w }, foot, dark }: Field): string =>
  dark
    ? ''
    : path('horizon', `M0 ${foot}V${f(foot - 9)}c30-9 60-3 92-10s58-1 88 3 60-10 94-6 70-4 ${w - 274} 2V${foot}z`);
const inversions = ({ air, ground, roof, foot, y, frame: { id, w } }: Field): string =>
  air.inversions
    .map(({ lo, hi, strength, onGround }, n) => {
      const height = (onGround ? hi : lo) - ground;
      if (height > roof || height < 20) return '';
      const at = y(height);
      const below = across(w, onGround ? foot : at + 24);
      return inversion(`${id}i${n}`, { edge: across(w, at), above: across(w, at - 12), below, strength, onGround });
    })
    .join('');

/** A low layer has the room of the cumulus. */
const lowLayer = ({ air }: Field): Deck | undefined =>
  air.decks.find(({ level, cover }) => level === 'low' && cover > RULES.coverSeen);
/** The base of a layer, px; null above the picture. */
const baseOf = ({ ground, y }: Field, { lo }: Deck): number | null =>
  lo - ground < 2500 ? Math.max(16, y(lo - ground)) : null;
/** The low layer, or two small cumulus. */
function clouds(field: Field): string {
  const { air, storm, frame } = field;
  const { id, w } = frame;
  const low = lowLayer(field);
  const base = low ? baseOf(field, low) : null;
  if (low)
    return base === null ? '' : layer(across(w, -9), across(w, base), { id: `${id}d`, bump: 30, cover: low.cover });
  if (storm || !air.thermalCloud) return '';
  return cloud(w * 0.24, 25, 42, 19, { seed: 1 }) + cloud(w * 0.6, 17, 30, 13, { seed: 2 });
}
function cloudNumber(field: Field): string {
  const { air, storm, frame } = field;
  const x = frame.w * 0.24;
  const at = (y: number, text: string, on?: 'cloud'): string =>
    frame.bare ? '' : part('cloud', words('number', x, y, text, { size: 'md', on, anchor: 'middle' }));
  const low = lowLayer(field);
  const base = low ? baseOf(field, low) : null;
  if (low) return base === null ? '' : at(Math.max(16, base - 6), frame.height(low.lo), 'cloud');
  if (storm) return '';
  if (air.unplaced.length) return at(32, UNKNOWN);
  return air.thermalCloud ? at(40, frame.height(air.thermalCloud.lo)) : '';
}
const zones = ({ place, y, ground, roof, frame: { w } }: Field): string =>
  airspace(place.airspace, z => y(z - ground), w, ground, ground + roof);
function rungs({ y, frame, rungs: heights }: Field): string {
  const say = frame.rung ?? frame.height;
  return heights
    .map(metres => {
      const line = path('rung', `M44 ${f(y(metres))}H${frame.w - 70}`);
      return frame.bare ? line : line + words('axis-number', 12, y(metres) + 5, say(metres), { size: 'md' });
    })
    .join('');
}

/** The ground, with the winch and its line on a tow strip. */
function strip({ frame, foot, roof, y }: Field): string {
  const { w, h, tow, wing } = frame;
  const winch = w * 0.74;
  const glider = { x: w * 0.43, y: y(Math.min(470, roof * 0.84)) };
  const grass = path('ground', `M-3 ${h + 3}V${foot}h3c60-4 130 3 200 1s130-3 ${w - 200} 0h3V${h + 3}z`);
  if (!tow) return grass;
  const line = `M${f(winch)} ${foot - 6}Q${f(w * 0.57)} ${f(foot - 14)} ${f(glider.x + 1)} ${f(glider.y + 11)}`;
  const machine =
    path('winch', 'M-3 -9h20v8h-20zM17 -6h7l3 3v2H17z') +
    circle('wheel', 3, 0, 3) +
    circle('wheel', 20, 0, 3) +
    circle('drum', 1, -9, 4.5);
  const pilot = wing ? placed({ x: glider.x, y: glider.y + 2 }, wing) : '';
  return path('tow-line', line) + grass + placed({ x: winch, y: foot }, machine) + pilot;
}
function chimney({ air, frame, dark, foot, y, ground, wind }: Field): string {
  if (frame.tow || dark || air.fog !== null) return '';
  const held = air.inversions.filter(({ onGround }) => onGround).map(({ hi }) => hi);
  const limit = held.length ? y(Math.max(...held) - ground) : null;
  return smoke(frame.w * 0.56, foot + 1, limit, -wind.speed / 6);
}
function climbs({ air: { lift }, storm, frame, foot }: Field): string {
  if (!lift || storm) return '';
  const x = frame.w * (frame.tow ? 0.62 : 0.4);
  const arrows = climbArrows(x, 30, foot - 16, lift.climb, lift.torn);
  if (frame.bare) return arrows;
  return arrows + liftNumber(frame, x, 18, lift);
}
function sock({ frame: { bare, marks }, foot, wind }: Field): string {
  const [x, y] = [76, foot - 12];
  if (!wind.own) return bare ? '' : words('number', x + 10, y, '?', { size: 'xl' });
  const art = windsock(x, foot, { speed: wind.speed, side: 'behind' }, { scale: 0.9 });
  return bare ? art : art + windNumber(wind, x + 4, y, marks.wind?.verdict);
}
function fogs({ air, y, ground, frame: { id, w, h } }: Field): string {
  if (air.fog === null) return '';
  const top = y(air.fog - ground);
  const line = [[-6, top] as const, [w / 2, top + 1] as const, [w + 6, top] as const];
  return fog(line, h + 2, `${id}f`);
}
function thunder({ air, storm, frame: { w } }: Field): string {
  if (storm) return stormCeiling(w) + bolt(w * 0.32, 48, 3);
  return air.storm === 1 ? bolt(w * 0.32, 24, 1.9, true) : '';
}
function falling({ air: { precipitation }, storm, foot, y, ground, frame: { w } }: Field): string {
  if (!precipitation && !storm) return '';
  return fall(8, w + 10, 28, foot, {
    kind: precipitation?.kind ?? 'rain',
    rate: precipitation?.rate ?? 3,
    melt: precipitation?.melts ? y(precipitation.melts - ground) : null,
    gap: 15
  });
}
function freezing({ air: { freezingLevel }, ground, roof, y, frame: { w } }: Field): string {
  if (freezingLevel === null || freezingLevel - ground >= roof) return '';
  if (freezingLevel <= ground + 60) return flake(w * 0.5, 14, 6.5);
  const at = y(freezingLevel - ground);
  return path('freezing-level', `M44 ${f(at)}H${w - 74}`) + flake(52, at, 6);
}
/** Wind that changes along the tow line. */
const change = ({ y, frame: { w, marks } }: Field): string =>
  marks.shear ? path('wind-change', `M${w - 74} ${f(y(300))}V${f(y(50))}`, { verdict: marks.shear.verdict }) : '';

function winds({ air, ground, y, frame, rungs: heights }: Field): string {
  const { w, strain, speed, bare } = frame;
  if (bare) return '';
  return heights
    .map(metres => {
      const at = y(metres);
      const wind = windAt(air.hour, ground + metres);
      if (!wind) return words('number', w - 34, at + 5, '?', { size: 'md', anchor: 'middle' });
      const judged = verdictOf(strain(ground + metres, wind.speed));
      const verdict = judged === 'ok' ? null : judged;
      return (
        rect('plate', { x: w - 59, y: at - 10.5, width: 49, height: 21, round: 10.5 }, { verdict }) +
        arrow(w - 46, at, wind, 0.95, { verdict, on: verdict && 'plate' }) +
        words('on-plate', w - 19, at + 5.3, speed(wind.speed), { size: 'base', anchor: 'end', verdict })
      );
    })
    .join('');
}

/** From the back to the front. */
const LAYERS: readonly ((field: Field) => string)[] = [
  backdrop,
  horizon,
  inversions,
  unknownCloud,
  clouds,
  zones,
  haze,
  cloudNumber,
  rungs,
  strip,
  chimney,
  field => part('lift', climbs(field)),
  field => part('wind', sock(field)),
  fogs,
  thunder,
  falling,
  freezing,
  change,
  winds
];
export function paintField(air: Air, place: Place, frame: FieldFrame): string {
  const field = fieldOf(air, place, frame);
  const art = LAYERS.map(paint => paint(field)).join('') + (frame.live ?? '');
  return group('scene', art, field.look);
}
