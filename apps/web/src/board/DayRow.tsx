/** A launch in the list by day: its hours in a strip and, as an option, the wind at its landing below. */
import { callText, landingVerdict, REASONS, type Spot } from '@av/pilot';
import { HOUR_MS } from '@av/sky/math';
import { widthOf } from '@av/sky/svg';
import { Mark, Svg } from '@av/ui';
import { markOf } from '../core/assessment.ts';
import { NO_BAR, type Bar, type Bars } from '../core/bar.ts';
import { hoursThere, isNow, msOf } from '../core/clock.ts';
import { landingAt, landingWindAtMs } from '../core/forecast.ts';
import { limitsNow } from '../core/limits.ts';
import { textScale } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayHours } from '../core/time.ts';
import { LiveChip } from '../live/LiveChip.tsx';
import { stationAt } from '../live/stations.ts';
import { blankStrip, strip } from '../paint/strip.ts';
import { Lift, liftOf } from './Lift.tsx';
import type { Row } from './rows.ts';

/** Width of the mark, of the climb sign and of the measured wind, px. */
const MARK = 52;
const LIFT = 20;
const LIVE = 48;
const HIGH = 42;
const LANDING_H = 14;
/** The wind at the landing in one hour. */
function landingBar(spot: Spot, ms: number): Bar {
  const wind = landingWindAtMs(spot, ms);
  if (!wind) return NO_BAR;
  const verdict = landingVerdict(limitsNow(), wind.speed);
  return { ...NO_BAR, verdict, height: verdict === 'no' ? 0 : 0.6 };
}
function Landing({ spot, day, w }: { readonly spot: Spot; readonly day: number; readonly w: number }) {
  const isBlank = landingAt(spot).state === 'blank';
  const bars = hoursThere(spot, day).map(ms => landingBar(spot, ms));
  const art = isBlank
    ? blankStrip(`pair-${spot.id.replace(/\W/g, '')}`, w, LANDING_H)
    : strip(bars, w, LANDING_H, { top: 3, sky: null });
  return (
    <i>
      <Svg of={art} />
    </i>
  );
}
/** The current moment in the strip of a launch, 0 to 1; null if it is another day there. */
function shareOf(spot: Spot, day: number): number | null {
  const [first] = hoursThere(spot, day);
  const share = ((msOf(S.t) - first!) / HOUR_MS + 0.5) / dayHours().length;
  return share >= 0 && share <= 1 ? share : null;
}
interface DayRowProps extends Row {
  /** Null without data. */
  readonly bars: Bars | null;
  readonly w: number;
  readonly day: number;
  /** Without data only the first row has a sign. */
  readonly isFirst: boolean;
}
export function DayRow({ spot, assessment, bars, w, day, isFirst }: DayRowProps) {
  const { id, name, flat } = spot;
  const { call } = assessment;
  const wide = w - MARK;
  const hasLanding = S.sideBySide && !flat;
  const isLive = isNow() && stationAt(spot) !== null;
  const tail = (liftOf(assessment) === null ? 0 : LIFT) + (isLive ? LIVE : 0);
  const art = bars
    ? strip(bars, wide, HIGH, { top: 17, sky: 17, signs: true, label: widthOf(name, 'md', 'name') * textScale(), tail })
    : blankStrip(`board-${id.replace(/\W/g, '')}`, wide, HIGH, { top: 18, sign: isFirst });
  const share = shareOf(spot, day);
  return (
    <button
      class="board-row"
      data-act={`open:${id}`}
      aria-label={`${name}, ${callText(call)}`}
      data-pair={hasLanding ? '' : undefined}
    >
      <Mark kind={markOf(call)} soft={call.soft} />
      <span class="board-hours" style={{ '--at': `${((share ?? 0) * 100).toFixed(2)}%` }}>
        <b>
          {name}
          {S.words && call.reason && <small> {REASONS[call.reason].name}</small>}
        </b>
        <em>
          {isLive && <LiveChip spot={spot} />}
          <Lift assessment={assessment} size="sm" />
        </em>
        <Svg of={art} />
        {hasLanding && <Landing spot={spot} day={day} w={wide} />}
        {bars && share !== null && <s />}
      </span>
    </button>
  );
}
