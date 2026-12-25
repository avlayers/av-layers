/** On the ground: the valley with its landing, and the launch with its wind. */
import { INK } from '../../ink.ts';
import { clamp, f, KMH } from '../../math.ts';
import { windAt } from '../../read/index.ts';
import { RULES } from '../../rules.ts';
import { LINE, smoke } from '../../shapes/index.ts';
import { sock } from './dial.ts';
import { label, type Scene } from './scene.ts';

/** Below this the air is calm, m/s: no arrow. */
const CALM = 0.8;
const landingX = ({ geo }: Scene): number => clamp(geo.launchX * 0.18, 30, 60);

/** Smoke of a house in the valley that goes flat under an inversion on the ground. */
export function chimney(scene: Scene): string {
  const { air, geo, place, dark } = scene;
  const held = air.lids.find(({ onGround, lo }) => onGround && lo < geo.hi);
  if (!held || dark || air.fog !== null || place.landing === null) return '';
  const lid = geo.y(held.hi);
  const x = landingX(scene);
  return lid < geo.ground(x) - 22 ? smoke(x + 46, geo.ground(x + 46) + 1, lid, 0) : '';
}
/** The landing flag, and the wind it stands in. */
export function landing(scene: Scene): string {
  const { air, geo, place, frame, ink } = scene;
  if (place.landing === null) return '';
  const failed = frame.marks.land;
  const x = landingX(scene);
  const y = geo.ground(x);
  const flag = `<path d="M${f(x)} ${f(y)}v-17l11 3.5-11 4.5" stroke="${ink}" stroke-width="2" fill="${failed ? INK.careFill : INK.white}" stroke-linejoin="round"/>`;
  const wind = frame.landingWind ?? windAt(air.hour, place.landing + 40);
  if (!wind || wind.speed <= CALM || frame.bare) return flag;
  const arrow = `<g transform="translate(${f(x + 5)} ${f(y - 27)}) rotate(${Math.round(wind.from + 180)})"><path d="M0 8V-8M-5.5 -2.5L0 -8.5 5.5 -2.5" ${LINE} stroke="${ink}" stroke-width="2.3"/></g>`;
  const number = label(scene, x + (failed ? 15 : 18), y - 21, frame.speed(wind.speed), { mark: failed, size: 16 });
  return flag + arrow + number;
}

/** Paper to the left of the arrow that is taken by the number of the climbs. */
function takenLeft({ air: { lift }, storm, geo, frame }: Scene): number {
  if (!lift || storm || frame.marks.wind === 'no') return 6;
  return geo.launchX - 122 + frame.height(lift.top).length * 4.3 + 7;
}
/** Height of the arrow: beside the sock, or over the ground when it comes from behind launch. */
function arrowY({ wind, geo, launchY }: Scene, long: number): number {
  let y = launchY - 17;
  if (wind.onto) return y;
  for (let aside = 13; aside < 26 + long + wind.wide; aside += 7) y = Math.min(y, geo.ground(geo.launchX + aside) - 15);
  return Math.max(15, y);
}
/** The arrow into the sock, with the wind and its gusts beside it. */
function launchWind(scene: Scene): string {
  const { geo, frame, wind, ink, paper } = scene;
  const { launchX } = geo;
  const failed = frame.marks.wind;
  const no = failed === 'no';
  const way = wind.onto ? -1 : 1;
  const room = launchX - 20 - wind.wide - (failed ? 7 : 1) - takenLeft(scene);
  const long = wind.onto ? Math.min(wind.reach, Math.max(13, room)) : wind.reach;
  const y = arrowY(scene, long);
  const blows = wind.speed > CALM;
  const tip = launchX + way * 13;
  const tail = tip + way * long;
  let out = '';
  if (blows) {
    const failedInk = no ? INK.noText : INK.careText;
    out += `<path d="M${f(tail)} ${f(y)}H${f(tip)}M${f(tip + way * 9)} ${f(y - 8)}l${-way * 9} 8 ${way * 9} 8" ${LINE} stroke="${wind.onto || !failed ? ink : failedInk}" stroke-width="${f(clamp(2.6 + wind.speed * KMH * 0.07, 2.6, 5))}"/>`;
  }
  const beside = blows ? tail + way * 7 : launchX - 15;
  const x = wind.onto || !blows ? beside - wind.wide : beside;
  if (failed)
    out += `<rect x="${f(x - 6)}" y="${f(y - 13)}" width="${f(wind.wide + 12)}" height="25" rx="${no ? 4 : 9}" fill="${no ? INK.no : INK.careFill}"/>`;
  const halo = failed
    ? ''
    : ` stroke="${paper}" stroke-width="3.5" stroke-opacity=".6" paint-order="stroke" stroke-linejoin="round"`;
  const onPlate = no ? INK.white : INK.deep;
  const text = (at: number, size: number, weight: number, words: string) =>
    `<text x="${f(at)}" y="${f(y + 6.5)}" font-size="${size}" font-weight="${weight}"${halo} fill="${failed ? onPlate : ink}">${words}</text>`;
  return out + text(x, 19, 780, wind.said) + text(x + wind.saidWide + 4, 14, 680, wind.gusts);
}
export function launch(scene: Scene): string {
  const { geo, launchY, frame, wind, ink, inCloud } = scene;
  const x = geo.launchX;
  const pole = `<path d="M${f(x)} ${f(launchY)}v-34" stroke="${ink}" stroke-width="2.8" stroke-linecap="round"${inCloud ? ' stroke-dasharray="3.5 3.5"' : ''}/>`;
  const dot = `<circle cx="${f(x)}" cy="${f(launchY)}" r="5" fill="${INK.white}" stroke="${INK.deep}" stroke-width="2.4"/>`;
  const numbers = !frame.bare && frame.marks.lee !== 'no';
  if (!wind.own)
    return `${pole}${numbers ? label(scene, x - 14, launchY - 12, '?', { anchor: 'end', size: 19 }) : ''}${dot}`;
  if (inCloud) return pole + dot;
  return `${pole}${sock(x, launchY - 32, wind.speed, wind.onto ? 1 : -1)}${numbers ? launchWind(scene) : ''}${dot}`;
}

/** Wind over the ridge that falls down on launch. */
export function lee(scene: Scene): string {
  const { air, place, geo, launchY, frame, storm, inCloud } = scene;
  if (frame.marks.lee !== 'no' || storm || inCloud) return '';
  const { w } = frame;
  const x = geo.launchX + 24;
  const y = launchY - 17;
  const crest = geo.y(Math.max(...place.back.map(([, z]) => z)));
  const top = Math.max(14, Math.min(crest, launchY) - 40);
  const bend = geo.launchX + 78;
  const fall = `<path d="M${w + 4} ${f(top)}C${f(w - 40)} ${f(top - 4)} ${f(bend + 24)} ${f(top - 2)} ${f(bend)} ${f((top + y) / 2 - 4)}S${f(x + 16)} ${f(y - 9)} ${f(x)} ${f(y)}M${f(x + 3)} ${f(y - 15)}L${f(x)} ${f(y)}l15 1" stroke="${INK.noText}" stroke-width="4.6" ${LINE}/>`;
  const above = windAt(air.hour, place.launch + RULES.aloft);
  if (!above || frame.bare) return fall;
  return fall + label(scene, w - 14, top + 24, frame.speed(above.speed), { mark: 'no', anchor: 'end', size: 16 });
}
