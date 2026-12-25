/** The legs of a route: length, wind along the leg, climb rate and arrival time. */
import { distance, kmh, REASONS, signed, type Flight, type Verdict } from '@av/pilot';
import { liftStep } from '@av/tokens';
import { Icon, Mark } from '@av/ui';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { hourOf } from '../core/time.ts';

/** A headwind has a care colour from this speed on, m/s. */
const HEADWIND = kmh(13);
/** The first of these on a leg is its verdict. */
const WORST: readonly Verdict[] = ['no', 'unknown', 'care'];
/** Mean of the known values; null without any. */
function mean(values: readonly (number | null)[]): number | null {
  const known = values.filter(value => value !== null);
  return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
}
const windText = (push: number | null, wind: (speed: number) => string): string => {
  if (push === null) return 'wind not known';
  return `${push < 0 ? 'headwind' : 'tailwind'} ${wind(Math.abs(push))}`;
};

/** `i` counts the legs from 1. */
function Leg({ i, flown }: { readonly i: number; readonly flown: Flight }) {
  const { points } = S.route;
  const { distance: far, wind, climb: rate, clock } = format();
  const own = flown.stretches.filter(({ leg }) => leg === i);
  const push = mean(own.map(one => (one.wind ? one.tailwind : null)));
  const climb = mean(own.map(({ air }) => air?.hour.lift.climb ?? null));
  const climbs = climb === null ? '?' : rate(climb);
  const worst = WORST.map(verdict => own.find(one => one.verdict === verdict)).find(Boolean);
  const metres = far(distance(points[i - 1]!, points[i]!));
  const arrive = clock(hourOf(flown.times[i]!));
  const words = [
    `Leg ${i}: ${metres}`,
    `arrive ${arrive}`,
    windText(push, wind),
    climb === null ? 'climbs not known' : `climbs ${climbs}`,
    ...(worst?.reason ? [REASONS[worst.reason].name] : [])
  ];
  return (
    <button class="leg" data-act={`route-pick:${i}`} aria-label={words.join(', ')}>
      <Mark kind={worst?.verdict ?? 'ok'} />
      <b>
        {i === points.length - 1 ? <Icon id="flag" size="sm" /> : i}
        <small>{metres}</small>
      </b>
      <span data-verdict={push !== null && push < -HEADWIND ? 'care' : undefined}>
        <Icon id="gust" size="sm" />
        {push === null ? '?' : signed(push, wind)}
      </span>
      <span data-lift={liftStep(climb ?? 0)}>
        <Icon id="lift" size="sm" />
        {climbs}
      </span>
      <time>{arrive}</time>
    </button>
  );
}
export const Legs = ({ flown }: { readonly flown: Flight }) => (
  <div class="rows legs" data-scroll>
    {S.route.points.slice(1).map((_, i) => (
      <Leg key={i} i={i + 1} flown={flown} />
    ))}
  </div>
);
