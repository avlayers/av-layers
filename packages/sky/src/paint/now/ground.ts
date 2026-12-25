/** On the ground: the landing field, and launch with its wind. */
import { clamp, f, KMH } from '../../math.ts';
import { windAt } from '../../read/index.ts';
import { isCalm } from '../../rules.ts';
import { arrow, flag, launchDot, smoke, sockFromEnd, windsock } from '../../shapes/index.ts';
import { sideOf } from '../../slope.ts';
import { path } from '../../svg.ts';
import { leePlace, windPlace } from './rooms.ts';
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
/** The landing field and its wind, in the plane of the picture. A landing that is not known has a question mark. */
export function landing(scene: Scene): string {
  const { air, geo, place, frame } = scene;
  const x = landingX(scene);
  const y = geo.ground(x);
  if (place.landing === null) return frame.bare ? '' : flag(x, y) + number(frame, x + 13, y - 4, '?');
  const verdict = frame.marks.land?.verdict;
  const field = flag(x, y, { verdict });
  const wind = frame.landingWind ?? windAt(air.hour, place.landing + 40);
  if (!wind || isCalm(wind.speed) || frame.bare) return field;
  const side = sideOf(wind.from, place.faces);
  const sign =
    side === 'side' ? sockFromEnd(x + 5, y - 28) : arrow(x + 5, y - 28, { speed: wind.speed, from: FROM[side] });
  return field + sign + number(frame, x + 17, y - 22, frame.speed(wind.speed), { verdict });
}

/** An arrow into the windsock, with the wind and its gusts beside it. The windsock alone shows calm air and a wind across the picture. */
function launchWind(scene: Scene): string {
  const { frame, wind } = scene;
  const verdict = frame.marks.wind?.verdict;
  const { way, arrow: shaft, left, y } = windPlace(scene);
  const numbers = windNumber(wind, left, y + 6.5, verdict);
  if (!shaft) return numbers;
  const { tail, tip } = shaft;
  const force = clamp((wind.speed * KMH) / 34);
  const d = `M${f(tail)} ${f(y)}H${f(tip)}M${f(tip + way * 9)} ${f(y - 8)}l${-way * 9} 8 ${way * 9} 8`;
  return path('launch-wind', d, { force, verdict: way > 0 ? verdict : null }) + numbers;
}
export function launch(scene: Scene): string {
  const { geo, launchY, frame, wind, inCloud } = scene;
  const x = geo.launchX;
  const hasNumbers = !frame.bare && !isLee(scene);
  const sock = windsock(x, launchY, wind.own && !inCloud ? wind : null, { data: { hidden: inCloud } });
  const dot = launchDot(x, launchY);
  if (!wind.own) {
    const unknown = hasNumbers ? number(frame, x - 14, launchY - 12, '?', { anchor: 'end', size: 'xl' }) : '';
    return sock + unknown + dot;
  }
  return sock + (hasNumbers && !inCloud ? launchWind(scene) : '') + dot;
}

/** Wind that comes over the ridge and falls onto launch. */
export function lee(scene: Scene): string {
  const { geo, launchY, frame, storm, inCloud } = scene;
  if (!isLee(scene) || storm || inCloud) return '';
  const { w, bare } = frame;
  const value = frame.marks.lee?.value;
  const x = geo.launchX + 24;
  const y = launchY - 17;
  const at = leePlace(scene);
  const top = at.y - 24;
  const bend = geo.launchX + 78;
  const d = `M${w + 4} ${f(top)}C${f(w - 40)} ${f(top - 4)} ${f(bend + 24)} ${f(top - 2)} ${f(bend)} ${f((top + y) / 2 - 4)}S${f(x + 16)} ${f(y - 9)} ${f(x)} ${f(y)}M${f(x + 3)} ${f(y - 15)}L${f(x)} ${f(y)}l15 1`;
  const speed =
    value === undefined || bare
      ? ''
      : number(frame, at.right, at.y, frame.speed(value), { verdict: 'no', anchor: 'end' });
  return path('lee', d) + speed;
}
