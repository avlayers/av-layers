/** The legs of a route: length, wind along the leg, climb rate and arrival time. */
import { distance, isWarning, lengthOf, passingAt, REASONS, settle, type Flight } from '@av/pilot';
import { mean } from '@av/air/math';
import { format, S } from '@av/state/view';
import { Icon, Mark } from '@av/ui';
import { Climb, Push } from './cells.tsx';
import { climbOn, metresNow, reasonAt, roughText, turnTime } from './flight.ts';
import { paneIcons } from '@av/tokens/pane-icons';

const windText = (push: number | null, wind: (speed: number) => string): string => {
  if (push === null) return 'no wind data';
  return `${push < 0 ? 'headwind' : 'tailwind'} ${wind(Math.abs(push))}`;
};

/** `i` counts the legs from 1. */
function Leg({ i, flown, isOpen }: { readonly i: number; readonly flown: Flight; readonly isOpen: boolean }) {
  const { points } = S.route;
  const { distance: far, wind, climb: rate, clock } = format();
  const own = flown.stretches.filter(({ leg }) => leg === i);
  const push = mean(own.map(one => (one.wind ? one.tailwind : null)));
  const climb = mean(own.map(climbOn));
  const { verdict, reason, soft } = settle(own);
  const warning = isWarning(verdict) && own.find(one => one.verdict === verdict && one.reason === reason);
  const end = lengthOf(points.slice(0, i + 1));
  const metres = far(distance(points[i - 1]!, points[i]!));
  const arrive = turnTime(flown, i);
  const rough = arrive !== null && flown.rough[i]!;
  const clockTime = arrive === null ? '–' : clock(arrive);
  const time = roughText(clockTime, rough);
  const words = [
    `Leg ${i}: ${metres}`,
    ...(arrive === null ? [] : [`arrive ${roughText(clockTime, rough, true)}`]),
    windText(push, wind),
    climb === null ? 'no lift data' : `climbs ${rate(climb)}`,
    ...(reason ? [REASONS[reason].name] : [])
  ];
  return (
    <button
      class="leg"
      data-act={`route-at:${Math.round(warning ? reasonAt(flown, warning) : end)}`}
      aria-label={words.join(', ')}
      aria-current={isOpen ? 'step' : undefined}
    >
      <Mark kind={verdict} soft={soft} />
      <b>
        {i === points.length - 1 ? <Icon id={paneIcons.flag} size="sm" /> : i}
        <small>{metres}</small>
        {reason && (
          <span data-verdict={isWarning(verdict) ? verdict : undefined}>
            <Icon id={REASONS[reason].icon} size="sm" />
          </span>
        )}
      </b>
      <Push of={push} />
      <Climb rate={climb} />
      <time>{time}</time>
    </button>
  );
}
/** A tap moves the wing to the warning on a leg, or to its end. The leg with the wing is marked. */
export function Legs({ flown }: { readonly flown: Flight }) {
  const metres = metresNow();
  const open = metres === null ? null : passingAt(flown, metres).stretch.leg;
  return (
    <div class="rows" data-scroll>
      {S.route.points.slice(1).map((_, i) => (
        // eslint-disable-next-line av/no-index-key -- positional
        <Leg key={i} i={i + 1} flown={flown} isOpen={open === i + 1} />
      ))}
    </div>
  );
}
