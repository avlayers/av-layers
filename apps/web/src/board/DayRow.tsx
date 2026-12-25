/** A launch in the list of a day: its hours in one strip, and under it the wind at its landing when the pilot asks for that. */
import { landingVerdict, REASONS, sayCall, type Spot } from '@av/pilot';
import { Mark, Svg } from '@av/ui';
import { NO_BAR, type Bar, type Bars } from '../core/bar.ts';
import { S } from '../core/state.ts';
import { HOURS } from '../core/time.ts';
import { hoursThere, isNow, kindOf, landingAt, landingWindAt, limitsNow, msOf } from '../core/world.ts';
import { LiveChip } from '../live/LiveChip.tsx';
import { witnessOf } from '../live/stations.ts';
import { blankStrip, strip } from '../paint/strip.ts';
import { Lift, liftOf } from './Lift.tsx';
import type { Row } from './rows.ts';

/** Room for the mark of the launch, for a letter of its name, for its climbs and for the wind measured there, px. */
const MARK = 52;
const LETTER = 7.4;
const LIFT = 20;
const LIVE = 48;
const HIGH = 42;
const LANDING_H = 14;
/** One hour of wind on the landing field. */
function landingBar(spot: Spot, ms: number): Bar {
  const wind = landingWindAt(spot, ms);
  if (!wind) return NO_BAR;
  const verdict = landingVerdict(limitsNow(), wind.speed);
  return { ...NO_BAR, verdict, height: verdict === 'no' ? 0 : 0.6 };
}
function Landing({ spot, day, w }: { readonly spot: Spot; readonly day: number; readonly w: number }) {
  const isBlank = landingAt(spot).state === 'blank';
  const bars = hoursThere(spot, day).map(ms => landingBar(spot, ms));
  const art = isBlank
    ? blankStrip(`pair-${spot.id.replace(/\W/g, '')}`, w, LANDING_H)
    : strip(bars, w, LANDING_H, { top: 3, sky: null, thick: 2 });
  return (
    <i>
      <Svg of={art} />
    </i>
  );
}
const HOUR_MS = 3_600_000;
/** Where the moment on the screen lies in the strip of a launch, as a share of it; null where it is another day there. */
function shareOf(spot: Spot, day: number): number | null {
  const [first] = hoursThere(spot, day);
  const share = ((msOf(S.t) - first!) / HOUR_MS + 0.5) / HOURS.length;
  return share >= 0 && share <= 1 ? share : null;
}
interface DayRowProps extends Row {
  /** null: nobody has its hours. */
  readonly bars: Bars | null;
  readonly w: number;
  readonly day: number;
  /** Speaks for all rows below it where nobody knows their hours. */
  readonly isFirst: boolean;
}
export function DayRow({ spot, look, bars, w, day, isFirst }: DayRowProps) {
  const { id, name, flat } = spot;
  const { call } = look;
  const wide = w - MARK;
  const hasLanding = S.pair && !flat;
  const isLive = isNow() && witnessOf(spot) !== null;
  const tail = (liftOf(look) === null ? 0 : LIFT) + (isLive ? LIVE : 0);
  const art = bars
    ? strip(bars, wide, HIGH, { top: 17, sky: 17, signs: true, label: name.length * LETTER, tail })
    : blankStrip(`board-${id.replace(/\W/g, '')}`, wide, HIGH, { top: 18, sign: isFirst });
  const share = shareOf(spot, day);
  return (
    <button
      class="board-row"
      data-act={`open:${id}`}
      aria-label={`${name}, ${sayCall(call)}`}
      data-pair={hasLanding ? '' : undefined}
    >
      <Mark kind={kindOf(call)} size={26} soft={call.soft} />
      <span class="board-hours" style={{ '--at': `${((share ?? 0) * 100).toFixed(2)}%` }}>
        <b>
          {name}
          {S.words && call.reason && <small> {REASONS[call.reason].name}</small>}
        </b>
        <em>
          {isLive && <LiveChip spot={spot} />}
          <Lift look={look} size={18} />
        </em>
        <Svg of={art} />
        {hasLanding && <Landing spot={spot} day={day} w={wide} />}
        {bars && share !== null && <s />}
      </span>
    </button>
  );
}
