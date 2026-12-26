/** The numbers in the picture of an hour as sentences, for a long press. */
import { pointName, type Spot } from '@av/pilot';
import { isCalm, RULES, sideOf, type PartName } from '@av/sky';
import { minBy } from '@av/sky/math';
import { assess } from '../core/assessment.ts';
import { landingAt, landingWind } from '../core/forecast.ts';
import { format, heightText } from '../core/format.ts';

const SIDES = { front: 'from the front', side: 'from the side', behind: 'from behind' } as const;
/** What a drawn height is. */
const cloudAt = (edge: 'base' | 'top', drawn: string): string =>
  /\d/.test(drawn) ? `Cloud ${edge} ${drawn} ${format().units.height}` : 'Cloud height not known';
/** `drawn` is the number in the picture. Null for a value that the forecast does not have. */
const SAYS: Readonly<Record<PartName, (spot: Spot, t: number, drawn: string) => string | null>> = {
  wind(spot, t) {
    const { wind, gust } = assess(spot, t).facts ?? {};
    if (!wind) return null;
    const { wind: speed, units } = format();
    const gusts = gust == null ? '' : `, gusts ${speed(gust)}`;
    const side = spot.flat ? `from ${pointName(wind.from)}` : SIDES[sideOf(wind.from, spot.faces)];
    return `Wind at launch ${speed(wind.speed)}${gusts} ${units.wind}${isCalm(wind.speed) ? '' : `, ${side}`}`;
  },
  aloft(spot, t) {
    const { above } = assess(spot, t).facts ?? {};
    const { wind, up, units } = format();
    return above == null
      ? null
      : `Strongest wind up to ${up(RULES.aloft)} ${units.height} above launch ${wind(above)} ${units.wind}`;
  },
  land(spot, t) {
    if (landingAt(spot).state === 'blank') return 'Landing not known';
    const wind = landingWind(spot, t);
    if (!wind) return 'Wind at the landing not known';
    return isCalm(wind.speed)
      ? 'Calm at the landing'
      : `Wind at the landing ${format().windFrom(wind.speed, wind.from)}`;
  },
  lift(spot, t) {
    const { climb = null, top = null } = assess(spot, t).facts ?? {};
    return climb === null || top === null
      ? null
      : `Thermals up to ${heightText(top, spot)} ${format().units.height}, climbs ${format().climbRate(climb)}`;
  },
  cloud: (_spot, _t, drawn) => cloudAt('base', drawn),
  'cloud-top': (_spot, _t, drawn) => cloudAt('top', drawn),
  lee(spot, t) {
    const { aloft } = assess(spot, t).facts ?? {};
    return aloft ? `Wind over the ridge from behind, ${format().wind(aloft.speed)} ${format().units.wind}` : null;
  },
  compass(spot, t) {
    const { wind } = assess(spot, t).facts ?? {};
    return `${wind && !isCalm(wind.speed) ? `Wind from ${pointName(wind.from)}. ` : ''}Green: directions the launch takes`;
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
