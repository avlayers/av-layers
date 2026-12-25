/** Wind on launch, on the landing, over the ridge from behind, and how much it changes with height. */
import type { Landing } from '@av/feed';
import { warns, type CheckId } from '@av/pilot';
import { RULES } from '@av/sky';
import { f } from '@av/sky/math';
import { escapeText } from '@av/ui';
import { S } from '../../core/state.ts';
import { HOURS } from '../../core/time.ts';
import { landingWind, U } from '../../core/world.ts';
import { checkOf, sign, verdictFill } from '../../paint/chart.ts';
import { barsRow } from './bars.ts';
import { dot, numberOf, verdictOf, type Day, type Row } from './row.ts';

const speed = (metres: number | undefined): string => (metres === undefined ? '?' : U().wind(metres));
export const launchWind = (day: Day): Row =>
  barsRow(day, {
    high: 46,
    icon: 'sock',
    ids: ['wind', 'gust'],
    name: 'Wind on launch, gusts in the lighter part. Dotted: your limit',
    limit: S.limits.gust,
    windOf: ({ facts }) =>
      facts?.wind ? { mean: facts.wind.speed, gust: Math.max(facts.gust ?? 0, facts.wind.speed) } : null,
    say: wind => [speed(wind?.mean), speed(day.here.facts?.gust ?? undefined)]
  });
export const windShear = (day: Day): Row =>
  barsRow(day, {
    high: 38,
    icon: 'shear',
    ids: ['shear'],
    name: 'How much the wind changes between 50 and 300 m. Dotted: where it gets rough on a line',
    limit: RULES.towJump,
    windOf: ({ facts }) => (facts?.jump == null ? null : { mean: facts.jump, gust: facts.jump }),
    say: jump => [speed(jump?.mean)]
  });
export const valleyWind = (day: Day, { name }: Landing): Row =>
  barsRow(day, {
    high: 38,
    icon: 'flag',
    ids: ['land'],
    name: `Wind at the landing, ${escapeText(name)}. Dotted: your limit`,
    limit: S.limits.land,
    windOf(_, hour) {
      const wind = landingWind(day.spot, day.midnight + hour);
      return wind ? { mean: wind.speed, gust: wind.speed } : null;
    },
    say: wind => [speed(wind?.mean)]
  });

/** Red or amber where the wind above launch is too strong or comes over the ridge from behind, a dashed box where nobody knows. */
const ABOVE: readonly CheckId[] = ['aloft', 'lee'];
export function windAbove(day: Day): Row {
  const { spot, looks, here, hours } = day;
  const high = 22;
  const own = verdictOf(day, ABOVE);
  const [icon, name] = spot.flat
    ? (['gust', 'Wind above'] as const)
    : (['lee', 'Wind above, or over the ridge from behind'] as const);
  const box = (i: number, y: number): string => {
    const verdict = checkOf(looks[i]!.call, ABOVE);
    const x = hours.at(HOURS[i]!);
    const left = x - hours.wide / 2 + 1;
    if (warns(verdict))
      return `<rect x="${f(left)}" y="${y + 1}" width="${f(hours.wide - 2)}" height="${high - 2}" rx="4" fill="${verdictFill(verdict)}"/>`;
    if (verdict === 'unknown')
      return `<rect x="${f(left + 1.5)}" y="${y + 3}" width="${f(hours.wide - 5)}" height="${high - 6}" rx="4" fill="none" stroke="var(--wm-ink-soft)" stroke-width="1.500" stroke-dasharray="3 3"/>`;
    return dot(x, y);
  };
  const number = (y: number): string => {
    if (own === 'ok') return numberOf(day, y, ABOVE, '', { icon: 'check' });
    return numberOf(day, y, ABOVE, speed(here.facts?.above ?? undefined));
  };
  return {
    high,
    draw: y => ({
      art: sign(icon, y, high, name, own) + looks.map((_, i) => box(i, y)).join(''),
      number: number(y + high / 2)
    })
  };
}
