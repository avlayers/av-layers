/** A launch in the list of a day: its hours in one strip, and under it the wind at its landing when the pilot asks for that. */
import { landingVerdict, REASONS, sayCall, type Spot } from '@av/pilot';
import { Mark, Svg } from '@av/ui';
import { NO_BAR, type Bar } from '../core/bar.ts';
import { S } from '../core/state.ts';
import { FIRST_HOUR, hourOf, HOURS } from '../core/time.ts';
import { isNow, kindOf, landingAt, landingWind, limitsNow } from '../core/world.ts';
import { LiveChip } from '../live/LiveChip.tsx';
import { blankStrip, strip } from '../paint/strip.ts';
import { Lift } from './Lift.tsx';
import type { Row } from './rows.ts';

/** Room for the mark of the launch, and for a letter of its name, px. */
const MARK = 52;
const LETTER = 7.4;
const HIGH = 42;
const LANDING_H = 14;
/** One hour of wind on the landing field. */
function landingBar(spot: Spot, t: number): Bar {
  const wind = landingWind(spot, t);
  if (!wind) return NO_BAR;
  const verdict = landingVerdict(limitsNow(), wind.speed);
  return { ...NO_BAR, verdict, height: verdict === 'no' ? 0 : 0.6 };
}
function Landing({ spot, day, w }: { readonly spot: Spot; readonly day: number; readonly w: number }) {
  const isBlank = landingAt(spot).state === 'blank';
  const bars = HOURS.map(hour => landingBar(spot, day * 24 + hour));
  const art = isBlank
    ? blankStrip(`pair-${spot.id.replace(/\W/g, '')}`, w, LANDING_H)
    : strip(bars, w, LANDING_H, { top: 3, sky: null, thick: 2 });
  return (
    <i>
      <Svg of={art} />
    </i>
  );
}
export function DayRow({ spot, look, bars, w, day }: Row & { readonly w: number; readonly day: number }) {
  const { id, name, flat } = spot;
  const { call } = look;
  const wide = w - MARK;
  const hasLanding = S.pair && !flat;
  const art = bars
    ? strip(bars, wide, HIGH, { top: 17, sky: 17, signs: true, label: name.length * LETTER })
    : blankStrip(`board-${id.replace(/\W/g, '')}`, wide, HIGH, { top: 18 });
  const at = `${(((hourOf(S.t) - FIRST_HOUR + 0.5) / HOURS.length) * 100).toFixed(2)}%`;
  return (
    <button
      class="board-row"
      data-act={`open:${id}`}
      aria-label={`${name}, ${sayCall(call)}`}
      data-pair={hasLanding ? '' : undefined}
    >
      <Mark kind={kindOf(call)} size={26} soft={call.soft} />
      <span class="board-hours" style={{ '--at': at }}>
        <b>
          {name}
          {S.words && call.reason && <small> {REASONS[call.reason].name}</small>}
        </b>
        <em>
          {isNow() && <LiveChip spot={spot} />}
          <Lift look={look} size={18} />
        </em>
        <Svg of={art} />
        {hasLanding && <Landing spot={spot} day={day} w={wide} />}
        <s />
      </span>
    </button>
  );
}
