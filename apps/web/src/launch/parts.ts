/** The numbers in the picture of an hour as sentences, for a long press. */
import { pointName, type Spot } from '@av/pilot';
import { isCalm, sideOf, type PartName } from '@av/sky';
import { minBy } from '@av/sky/math';
import { assess } from '../core/assessment.ts';
import { landingAt, landingWind } from '../core/forecast.ts';
import { format, heightText } from '../core/format.ts';

const SIDES = { front: 'from the front', side: 'from the side', behind: 'from behind' } as const;
/** Null for a value that the forecast does not have. */
const SAYS: Readonly<Record<PartName, (spot: Spot, t: number) => string | null>> = {
  wind(spot, t) {
    const { wind, gust } = assess(spot, t).facts ?? {};
    if (!wind) return null;
    const { wind: speed, units } = format();
    const gusts = gust == null ? '' : `, gusts ${speed(gust)}`;
    const side = spot.flat ? `from ${pointName(wind.from)}` : SIDES[sideOf(wind.from, spot.faces)];
    return `Wind at launch ${speed(wind.speed)}${gusts} ${units.wind}${isCalm(wind.speed) ? '' : `, ${side}`}`;
  },
  land(spot, t) {
    if (landingAt(spot).state === 'blank') return 'Landing not known';
    const wind = landingWind(spot, t);
    if (!wind) return null;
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
  cloud(spot, t) {
    const ceiling = assess(spot, t).facts?.ceiling ?? null;
    return ceiling === null ? null : `Cloud base ${heightText(ceiling, spot)} ${format().units.height}`;
  },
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
export function partAt(drawing: Element, x: number, y: number): PartName | null {
  const parts = [...drawing.querySelectorAll<SVGElement>('[data-part]')].map(el => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return { name: el.dataset['part'] as PartName, away: Math.hypot(beyond(x, left, right), beyond(y, top, bottom)) };
  });
  const nearest = minBy(parts, ({ away }) => away);
  return nearest && nearest.away <= NEAR ? nearest.name : null;
}
export const partText = (name: PartName, spot: Spot, t: number): string | null => SAYS[name](spot, t);
