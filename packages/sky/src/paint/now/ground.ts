/** On the ground: the landing field, and launch with its wind. */
import { clamp, f, KMH } from '../../math.ts';
import { windAt } from '../../read/index.ts';
import { RULES } from '../../rules.ts';
import { arrow, flag, launchDot, plate, smoke, windsock } from '../../shapes/index.ts';
import { path, words } from '../../svg.ts';
import { number, type Scene } from './scene.ts';

/** m/s */
const CALM = 0.8;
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
export function landing(scene: Scene): string {
  const { air, geo, place, frame } = scene;
  if (place.landing === null) return '';
  const verdict = frame.marks.land;
  const x = landingX(scene);
  const y = geo.ground(x);
  const field = flag(x, y, { verdict });
  const wind = frame.landingWind ?? windAt(air.hour, place.landing + 40);
  if (!wind || wind.speed <= CALM || frame.bare) return field;
  return field + arrow(x + 5, y - 28, wind) + number(scene, x + 17, y - 22, frame.speed(wind.speed), { verdict });
}

/** Right edge of the number of the climbs, px. */
function takenLeft({ air: { lift }, storm, geo, frame }: Scene): number {
  if (!lift || storm || frame.marks.wind === 'no') return 6;
  return geo.launchX - 122 + frame.height(lift.top).length * 4.3 + 7;
}
/** Height of the arrow: beside the windsock, or above the ground if the wind comes from behind. */
function arrowY({ wind, geo, launchY }: Scene, long: number): number {
  let y = launchY - 17;
  if (wind.isUphill) return y;
  for (let aside = 13; aside < 26 + long + wind.width; aside += 7)
    y = Math.min(y, geo.ground(geo.launchX + aside) - 15);
  return Math.max(15, y);
}
/** An arrow into the windsock, with the wind and its gusts beside it. */
function launchWind(scene: Scene): string {
  const { geo, frame, wind } = scene;
  const { launchX } = geo;
  const verdict = frame.marks.wind;
  const way = wind.isUphill ? -1 : 1;
  const room = launchX - 20 - wind.width - takenLeft(scene);
  const long = wind.isUphill ? Math.min(wind.arrowLength, Math.max(13, room)) : wind.arrowLength;
  const y = arrowY(scene, long);
  const blows = wind.speed > CALM;
  const tip = launchX + way * 13;
  const tail = tip + way * long;
  const force = clamp((wind.speed * KMH) / 34);
  const d = `M${f(tail)} ${f(y)}H${f(tip)}M${f(tip + way * 9)} ${f(y - 8)}l${-way * 9} 8 ${way * 9} 8`;
  const shaft = blows ? path('launch-wind', d, { force, verdict: wind.isUphill ? null : verdict }) : '';
  const beside = blows ? tail + way * 3 : launchX - 11;
  const x = wind.isUphill || !blows ? beside - wind.width : beside;
  const { speedText, gustText } = wind;
  const text = verdict
    ? plate(x, y + 6.5, speedText, { size: 'xl', small: gustText, verdict })
    : words('number', x + 7, y + 6.5, speedText, { size: 'xl' }, gustText);
  return shaft + text;
}
export function launch(scene: Scene): string {
  const { geo, launchY, frame, wind, inCloud } = scene;
  const x = geo.launchX;
  const hasNumbers = !frame.bare && frame.marks.lee !== 'no';
  const blowing =
    wind.own && !inCloud ? { speed: wind.speed, side: wind.isUphill ? (1 as const) : (-1 as const) } : null;
  const sock = windsock(x, launchY, blowing, { data: { hidden: inCloud } });
  const dot = launchDot(x, launchY);
  if (!wind.own) {
    const unknown = hasNumbers ? number(scene, x - 14, launchY - 12, '?', { anchor: 'end', size: 'xl' }) : '';
    return sock + unknown + dot;
  }
  return sock + (hasNumbers && !inCloud ? launchWind(scene) : '') + dot;
}

/** Wind that comes over the ridge and falls onto launch. */
export function lee(scene: Scene): string {
  const { air, place, geo, launchY, frame, storm, inCloud } = scene;
  if (frame.marks.lee !== 'no' || storm || inCloud) return '';
  const { w } = frame;
  const x = geo.launchX + 24;
  const y = launchY - 17;
  const crest = geo.y(Math.max(...place.back.map(([, z]) => z)));
  const top = Math.max(14, Math.min(crest, launchY) - 40);
  const bend = geo.launchX + 78;
  const d = `M${w + 4} ${f(top)}C${f(w - 40)} ${f(top - 4)} ${f(bend + 24)} ${f(top - 2)} ${f(bend)} ${f((top + y) / 2 - 4)}S${f(x + 16)} ${f(y - 9)} ${f(x)} ${f(y)}M${f(x + 3)} ${f(y - 15)}L${f(x)} ${f(y)}l15 1`;
  const above = windAt(air.hour, place.launch + RULES.aloft);
  const speed =
    above && !frame.bare
      ? number(scene, w - 14, top + 24, frame.speed(above.speed), { verdict: 'no', anchor: 'end' })
      : '';
  return path('lee', d) + speed;
}
