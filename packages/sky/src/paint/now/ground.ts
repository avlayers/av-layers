/** On the ground: the landing field, and launch with its wind. */
import { UNKNOWN } from '../../hour.ts';
import { clamp, f, KMH, type Wind } from '../../math.ts';
import { windAt } from '../../read/index.ts';
import { isCalm, RULES } from '../../rules.ts';
import { arrow, flag, launchDot, plateWidth, smoke, sockFromEnd, windsock } from '../../shapes/index.ts';
import { sideOf, type Slope } from '../../slope.ts';
import { path, type Data } from '../../svg.ts';
import { highPlace, leeLine, SIGN, windPlace } from './rooms.ts';
import { isLee, number, windNumber, type Scene } from './scene.ts';

const landingX = ({ geo }: Scene): number => clamp(geo.launchX * 0.18, 30, 60);

/** A house in the valley. Its smoke goes flat below an inversion on the ground. */
export function chimney(scene: Scene): string {
  const { air, geo, place, dark } = scene;
  const held = air.inversions.find(({ onGround, lo }) => onGround && lo < geo.hi);
  if (!held || dark || air.fog !== null || place.landing === null) return '';
  const limit = geo.y(held.hi);
  const x = landingX(scene);
  return limit < geo.ground(x) - 22 ? smoke(x + 46, geo.ground(x + 46) + 1, limit, 0) : '';
}
/** Directions of an arrow to the right and to the left, degrees. */
const FROM = { front: 270, behind: 90 } as const;
/** A wind in the plane of the picture. Across it is a windsock seen from its end. */
function windSign(x: number, y: number, { speed, from }: Wind, slope: Slope, data: Data = {}): string {
  const side = sideOf(from, slope);
  return side === 'side' ? sockFromEnd(x, y) : arrow(x, y, { speed, from: FROM[side] }, 1, data);
}
/** The landing field and its wind, in the plane of the picture. A question mark if one of them is not known. */
export function landing(scene: Scene): string {
  const { air, geo, place, frame } = scene;
  const x = landingX(scene);
  const y = geo.ground(x);
  const unknown = flag(x, y) + number(frame, x + 13, y - 4, UNKNOWN);
  if (place.landing === null) return unknown;
  const { landingWind: wind = windAt(air.hour, place.landing + RULES.overLanding) } = frame;
  if (!wind) return unknown;
  const verdict = frame.marks.land?.verdict;
  const field = flag(x, y, { verdict });
  if (isCalm(wind.speed)) return field;
  const sign = windSign(x + 5, y - 28, wind, place);
  return field + sign + number(frame, x + 17, y - 22, frame.speed(wind.speed), { verdict });
}

/** An arrow into the windsock, with the wind and its gusts beside it. The windsock alone shows calm air and a wind across the picture. */
function launchWind(scene: Scene): string {
  const { frame, wind } = scene;
  const { wind: speed, from } = frame.marks;
  const { way, arrow: shaft, left, y } = windPlace(scene);
  const numbers = windNumber(wind, left, y + 6.5, speed?.verdict);
  if (!shaft) return numbers;
  const { tail, tip } = shaft;
  const force = clamp((wind.speed * KMH) / 34);
  const d = `M${f(tail)} ${f(y)}H${f(tip)}M${f(tip + way * 9)} ${f(y - 8)}l${-way * 9} 8 ${way * 9} 8`;
  return path('launch-wind', d, { force, verdict: from?.verdict }) + numbers;
}
export function launch(scene: Scene): string {
  const { geo, launchY, frame, wind, inCloud } = scene;
  const x = geo.launchX;
  const sock = windsock(x, launchY, wind.own && !inCloud ? wind : null, { data: { hidden: inCloud } });
  const dot = launchDot(x, launchY);
  if (!wind.own) {
    return sock + number(frame, x - 14, launchY - 12, UNKNOWN, { anchor: 'end', size: 'xl' }) + dot;
  }
  return sock + (inCloud ? '' : launchWind(scene)) + dot;
}

/** Wind that comes over the ridge and falls onto launch. */
export function lee(scene: Scene): string {
  const { frame, storm, inCloud } = scene;
  if (!isLee(scene) || storm || inCloud) return '';
  const { w } = frame;
  const value = frame.marks.lee?.value;
  const at = highPlace(scene);
  const {
    top,
    bend: [bendX, bendY],
    tip: [x, y]
  } = leeLine(scene);
  const fall = `M${w + 4} ${f(top)}C${f(w - 40)} ${f(top - 4)} ${f(bendX + 24)} ${f(top - 2)} ${f(bendX)} ${f(bendY)}`;
  const d = `${fall}S${f(x + 16)} ${f(y - 9)} ${f(x)} ${f(y)}M${f(x + 3)} ${f(y - 15)}L${f(x)} ${f(y)}l15 1`;
  const speed =
    value === undefined ? '' : number(frame, at.right, at.y, frame.speed(value), { verdict: 'no', anchor: 'end' });
  return path('lee', d) + speed;
}
/** A strong wind above launch. */
export function aloft(scene: Scene): string {
  const { air, place, frame, storm, inCloud } = scene;
  const { aloft: mark } = frame.marks;
  if (!mark || isLee(scene) || storm || inCloud) return '';
  const { right, y } = highPlace(scene);
  const text = mark.value === undefined ? '' : frame.speed(mark.value);
  const wide = text && plateWidth(text, { size: 'lg' });
  const { verdict } = mark;
  const wind = windAt(air.hour, place.launch + RULES.aloft);
  const sign = wind ? windSign(right - Number(wide) - SIGN / 2, y - 6, wind, place, { verdict }) : '';
  return sign + (text && number(frame, right, y, text, { verdict, anchor: 'end' }));
}
