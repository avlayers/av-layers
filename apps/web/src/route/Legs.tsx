/** Leg by leg: how far, the wind along it, its climbs, and when you get there. */
import { distance, kmh, ROUTE_REASONS, signed, type Flight, type Verdict } from '@av/pilot';
import { liftInk } from '@av/sky';
import { Icon, Mark } from '@av/ui';
import { isShort, isWide } from '../core/size.ts';
import { isDark, S } from '../core/state.ts';
import { hourOf } from '../core/time.ts';
import { U } from '../core/world.ts';

/** From this headwind on it is amber, m/s. */
const HEADWIND = kmh(13);
/** The first of these on a leg is what the leg is judged by. */
const WORST: readonly Verdict[] = ['no', 'unknown', 'care'];
/** Of what is known; null where nothing is. */
function mean(values: readonly (number | null)[]): number | null {
  const known = values.filter(value => value !== null);
  return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
}
const sayWind = (push: number | null, wind: (speed: number) => string): string => {
  if (push === null) return 'wind not known';
  return `${push < 0 ? 'headwind' : 'tailwind'} ${wind(Math.abs(push))}`;
};
/** Height of the list, px. */
function most(): string {
  if (isWide()) return 'none';
  return isShort() ? '170px' : '226px';
}

/** `i` counts the legs from 1. */
function Leg({ i, flown }: { readonly i: number; readonly flown: Flight }) {
  const { points } = S.route;
  const { distance: far, wind, climb: rate, clock } = U();
  const own = flown.stretches.filter(({ leg }) => leg === i);
  const push = mean(own.map(one => (one.wind ? one.push : null)));
  const climb = mean(own.map(({ air }) => air?.hour.lift.climb ?? null));
  const climbs = climb === null ? '?' : rate(climb);
  const worst = WORST.map(verdict => own.find(one => one.verdict === verdict)).find(Boolean);
  const metres = far(distance(points[i - 1]!, points[i]!));
  const arrive = clock(hourOf(flown.times[i]!));
  const words = [
    `Leg ${i}: ${metres}`,
    `arrive ${arrive}`,
    sayWind(push, wind),
    climb === null ? 'climbs not known' : `climbs ${climbs}`,
    ...(worst?.reason ? [ROUTE_REASONS[worst.reason].name] : [])
  ];
  return (
    <button class="leg" data-act={`route-pick:${i}`} aria-label={words.join(', ')}>
      <Mark kind={worst?.verdict ?? 'ok'} size={24} />
      <b>
        {i === points.length - 1 ? <Icon id="flag" size={17} weight={2.6} /> : i}
        <small>{metres}</small>
      </b>
      <span data-tone={push !== null && push < -HEADWIND ? 'care' : undefined}>
        <Icon id="gust" size={18} weight={2.2} />
        {push === null ? '?' : signed(push, wind)}
      </span>
      <span style={{ '--c': liftInk(climb ?? 0, isDark()) }}>
        <Icon id="lift" size={18} weight={2.3} />
        {climbs}
      </span>
      <time>{arrive}</time>
    </button>
  );
}
export const Legs = ({ flown }: { readonly flown: Flight }) => (
  <div class="rows" data-scroll style={{ '--most': most() }}>
    {S.route.points.slice(1).map((_, i) => (
      <Leg key={i} i={i + 1} flown={flown} />
    ))}
  </div>
);
