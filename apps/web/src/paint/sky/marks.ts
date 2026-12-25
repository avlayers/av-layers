/** What stands on the weather. Over a day: its wind, the line of time and airspace. Over the week: for each day the wind and the best top. */
import { isFlyable, windVerdict, type Blow, type Spot, type Verdict } from '@av/pilot';
import { liftInk, paintWind, rises, RULES, shapes } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { light } from '@av/tokens';
import { isDark, S } from '../../core/state.ts';
import { DAYS, FIRST_HOUR, HOURS } from '../../core/time.ts';
import { heightText, limitsNow, look } from '../../core/world.ts';
import { windBetween, type Moment } from '../moment.ts';
import { dayHeld, dayOf, placeOf } from '../place.ts';
import { GUTTER, INK, PAPER, text, TIME, timeLine } from '../text.ts';
import { dayWidth, type Camera } from './camera.ts';
import { edgesOf, frameOf } from './days.ts';
import { ladder } from './ladder.ts';
import { windHeights, type Paper } from './paper.ts';
import { roofs } from './roofs.ts';

interface Now {
  readonly t: number;
  readonly day: number;
  readonly hour: number;
  readonly moment: Moment;
}
/** Hours with wind marks over the whole height. */
const WIND_HOURS = [7, 10, 13, 16, 19] as const;
/** Up to this hour there is room for the wind on the right of the line of time. */
const TURNS_AT = 13.2;
/** Marks keep this far from the line of time, and farther on the side where the wind of the hour stands, px. */
const FREE = { beside: 36, ladder: 70 };
export function dayMarks(paper: Paper, camera: Camera, id: string, { t, day, hour, moment }: Now): string {
  const { spot } = paper;
  const x = camera.xOf(day);
  const side = hour > TURNS_AT ? -1 : 1;
  const winds = paintWind(dayOf(spot, day), placeOf(spot), frameOf(paper, day, x, { id, detail: 2 }), {
    hours: WIND_HOURS,
    heights: windHeights(paper),
    style: S.map.mark,
    skip(at) {
      const away = (x(at) - x(hour)) * side;
      return away > -FREE.beside && away < FREE.ladder;
    }
  });
  return winds + roofs(paper) + timeLine(x(hour), paper.h) + ladder(paper, { x: x(hour), side, t, now: moment });
}
/** While a day slides in, only the line of time stands, where it will be. */
export const slidingMarks = ({ w, h }: Paper, hour: number): string =>
  timeLine(GUTTER + ((hour - FIRST_HOUR + 0.5) * dayWidth(w)) / HOURS.length, h);

const WIND_INK: Readonly<Partial<Record<Verdict, string>>> = { no: light.no, care: '#9a5b00' };
function windMark(x: number, y: number, blow: Blow): string {
  const ink = WIND_INK[windVerdict(limitsNow(), blow.speed)] ?? light.ink;
  const halo = '#fff';
  if (S.map.mark === 'arrow') return shapes.arrow(x, y, blow, ink, 0.92, halo);
  return shapes.barb(x, y, blow.from, blow.speed, ink, { size: 18, halo });
}

interface Best {
  readonly hour: number;
  readonly top: number;
  readonly climb: number;
}
/** The highest climb of a day in an hour that can be flown. */
function bestOf(spot: Spot, day: number): Best | null {
  let best: Best | null = null;
  for (const hour of HOURS) {
    const { call, facts } = look(spot, day * 24 + hour);
    if (!isFlyable(call.verdict) || !facts || facts.top === null) continue;
    const { top, climb } = facts;
    if (rises(climb) && top > (best?.top ?? 0)) best = { hour, top, climb };
  }
  return best;
}
/** The hour whose wind stands for a day. */
const MIDDAY = 13;
/** The number over the best top: half the width of a digit, its height, and how far it keeps from a wind mark, px. */
const DIGIT = 3.7;
const NUMBER = 13;
const CLEAR = 9;
/** Just over the top of the lift, or over the wind mark that stands there. */
function numberLine(top: number, marks: readonly number[]): number {
  const line = top - 7;
  const mark = marks.find(at => line > at - CLEAR && line - NUMBER < at + CLEAR);
  return Math.max(NUMBER, mark === undefined ? line : mark - CLEAR);
}
/** One day of the week: the wind on launch and high above it, and the best top with its height. */
function dayInWeek({ spot, scale, y }: Paper, x: (hour: number) => number, day: number): string {
  const high = Math.min(scale.hi - 330, spot.alt + 1100);
  const heights = scale.flat
    ? [{ mark: spot.alt + 300, read: spot.alt + 300 }]
    : [
        { mark: spot.alt, read: spot.alt + RULES.overLaunch },
        { mark: high, read: high }
      ];
  const winds = heights.map(({ mark, read }) => {
    const blow = windBetween(spot, read, day * 24 + MIDDAY);
    return blow ? windMark(x(MIDDAY), y(mark), blow) : '';
  });
  const best = bestOf(spot, day);
  if (!best) return winds.join('');
  const words = heightText(best.top, spot).replace(',', '');
  const half = words.length * DIGIT + 2;
  const [left, right] = edgesOf(x);
  const at = clamp(x(best.hour), left + half, right - half);
  const color = liftInk(best.climb, isDark());
  const line = numberLine(
    y(best.top),
    heights.map(({ mark }) => y(mark))
  );
  return winds.join('') + text(at, line, words, { align: 'middle', size: NUMBER, weight: 800, color, halo: PAPER });
}
export function weekMarks(paper: Paper, { first, xOf }: Camera, day: number): string {
  const [left, right] = edgesOf(xOf(day));
  const frame = `<rect x="${f(left - 1)}" y="1" width="${f(right - left + 2)}" height="${paper.h - 2}" rx="5" fill="none" stroke="${INK}" stroke-width="2.600"/>`;
  const shown = Array.from({ length: DAYS }, (_, i) => first + i).filter(one => dayHeld(paper.spot, one));
  return shown.map(one => dayInWeek(paper, xOf(one), one)).join('') + frame;
}
export const weekLine = ({ h }: Paper, x: number): string =>
  `<path d="M${f(x)} 0V${h}" stroke="${TIME}" stroke-width="2"/>`;
