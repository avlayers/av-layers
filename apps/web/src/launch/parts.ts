/** The numbers in the picture of an hour as sentences, for a long press. */
import { pointName, quantity, type Spot } from '@av/pilot';
import { isLight, RULES, sideOf } from '@av/air';
import type { PartName } from '@av/sky';
import { minBy } from '@av/air/math';
import { assess } from '../core/assessment.ts';
import { format, heightText } from '../core/format.ts';

const SIDES = { front: 'headwind', side: 'crosswind', behind: 'tailwind' } as const;
/** What a drawn height is. */
const cloudAt = (edge: 'base' | 'top', drawn: string): string =>
  /\d/.test(drawn) ? `Cloud ${edge} ${drawn} ${format().units.height}` : 'No cloud base data';
/** `drawn` is the number in the picture. Null for a value that the forecast does not have. */
const SAYS: Readonly<Record<PartName, (spot: Spot, t: number, drawn: string) => string | null>> = {
  wind(spot, t) {
    const { wind, gust } = assess(spot, t).facts ?? {};
    if (!wind) return null;
    const { wind: speed, units } = format();
    const gusts = gust == null ? '' : `, gusts ${speed(gust)}`;
    const side = spot.flat ? `from ${pointName(wind.from)}` : SIDES[sideOf(wind.from, spot)];
    return `Wind at launch ${speed(wind.speed)}${gusts} ${units.wind}${isLight(wind.speed) ? '' : `, ${side}`}`;
  },
  aloft(spot, t) {
    const { above } = assess(spot, t).facts ?? {};
    const { wind, units } = format();
    const high = quantity('height', RULES.aloft, units).join(' ');
    return above == null ? null : `Maximum wind up to ${high} AGL ${wind(above)} ${units.wind}`;
  },
  lift(spot, t) {
    const { climb = null, top = null } = assess(spot, t).facts ?? {};
    return climb === null || top === null
      ? null
      : `Top of lift ${heightText(top, spot)} ${format().units.height}, climb rate ${format().climbRate(climb)}`;
  },
  cloud: (_spot, _t, drawn) => cloudAt('base', drawn),
  'cloud-top': (_spot, _t, drawn) => cloudAt('top', drawn),
  lee(spot, t) {
    const { aloft } = assess(spot, t).facts ?? {};
    return aloft ? `Lee, wind over the ridge ${format().wind(aloft.speed)} ${format().units.wind}` : null;
  },
  compass(spot, t) {
    const { wind } = assess(spot, t).facts ?? {};
    return `${wind && !isLight(wind.speed) ? `Wind from ${pointName(wind.from)}. ` : ''}Green: launch sectors`;
  }
};

/** A finger at this distance from a part still means it, px. */
const NEAR = 14;
const beyond = (value: number, from: number, to: number): number => Math.max(from - value, 0, value - to);
/** The part of a drawing nearest to a position on the screen. */
export function partAt(drawing: Element, x: number, y: number): SVGElement | null {
  const parts = [...drawing.querySelectorAll<SVGElement>('[data-part]')].map(el => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return { el, away: Math.hypot(beyond(x, left, right), beyond(y, top, bottom)) };
  });
  const nearest = minBy(parts, ({ away }) => away);
  return nearest && nearest.away <= NEAR ? nearest.el : null;
}
export const partText = ({ dataset, textContent }: SVGElement, spot: Spot, t: number): string | null =>
  SAYS[dataset['part'] as PartName](spot, t, textContent);
