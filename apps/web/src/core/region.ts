/** All launches in view as one bar per hour: their mean lift, the weather, the share that is flyable, and the main reason against it. */
import { choiceKey, mapReading, type Choice, type LaunchWeek, type Reading } from '@av/feed';
import { isFlyable, nameOf, REASONS, type Reason, type Verdict } from '@av/pilot';
import { rises } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { mean } from '@av/sky/math';
import { assessHour } from './assessment.ts';
import { barOf, NO_BAR, type Bar, type Bars } from './bar.ts';
import { msOf } from './clock.ts';
import { chosen, dataVersion, viewFeed } from './feed.ts';
import { limitsKey } from './limits.ts';
import { dayHours } from './time.ts';
import { wholeBox } from './view.ts';

interface LaunchBar {
  readonly bar: Bar;
  readonly reason: Reason | null;
}
/** Least shares of the launches: for a flyable region, and for storms, rain and cloud. */
export const FLYABLE = 0.15;
const STORMY = 0.3;
const WET = 0.4;
const CLOUDY = 0.5;
function regionVerdict(ok: number, care: number): Verdict {
  if (ok >= FLYABLE) return 'ok';
  return ok + care >= FLYABLE ? 'care' : 'no';
}
type Share = (test: (bar: Bar) => boolean) => number;
function regionSky(share: Share): Bar['sky'] {
  if (share(bar => bar.sky === 3) > STORMY) return 3;
  if (share(bar => bar.sky >= 2) > WET) return 2;
  return share(bar => bar.sky === 1) > CLOUDY ? 1 : 0;
}
/** The most frequent reason of the launches that are not flyable. */
function mainReason(launches: readonly LaunchBar[]): Reason | null {
  const counts = new Map<Reason, number>();
  for (const { bar, reason } of launches)
    if (bar.verdict !== 'ok' && reason) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  const max = Math.max(0, ...counts.values());
  return [...counts].find(([, count]) => count === max)?.[0] ?? null;
}
/** The mean lift of the launches at which it can be used; none if they are few. */
function regionLift(launches: readonly LaunchBar[]): Pick<Bar, 'climb' | 'height' | 'isRough'> {
  const open = launches.map(({ bar }) => bar).filter(({ height }) => height > 0);
  if (open.length < FLYABLE * launches.length) return { climb: null, height: 0, isRough: false };
  const climb = mean(open.map(bar => bar.climb ?? 0));
  return {
    climb: rises(climb) ? climb : null,
    height: mean(open.map(({ height }) => height)) ?? 0,
    isRough: open.every(({ isRough }) => isRough)
  };
}
function regionBar(all: readonly LaunchBar[]): Bar {
  const launches = all.filter(({ bar }) => bar.verdict !== 'unknown');
  if (!launches.length) return NO_BAR;
  const share: Share = test => launches.filter(({ bar }) => test(bar)).length / launches.length;
  const verdict = regionVerdict(
    share(bar => bar.verdict === 'ok'),
    share(bar => bar.verdict === 'care')
  );
  const reason = verdict === 'ok' ? null : mainReason(launches);
  /* those that make the region flyable; complete if they are enough whatever the forecast of the others is */
  const flyable = launches.filter(({ bar }) => (verdict === 'ok' ? bar.verdict === 'ok' : isFlyable(bar.verdict)));
  const isComplete = flyable.some(({ bar }) => !bar.soft) && flyable.length >= FLYABLE * all.length;
  return {
    ...regionLift(launches),
    verdict,
    soft: verdict !== 'no' && !isComplete,
    sky: regionSky(share),
    sign: reason ? REASONS[reason].icon : null,
    name: nameOf(reason)
  };
}

/** The days of the open model, and of those that are compared with it. */
const days = new Cache<string, Bars>(64);
export function regionBars(day: number, choice: Choice = chosen()): Reading<Bars> {
  return mapReading(viewFeed().launchWeeks(wholeBox(), choice), weeks => {
    const launchBar = ({ spot, week }: LaunchWeek, hour: number): LaunchBar => {
      const { call, facts } = assessHour(spot, week.at(msOf(day * 24 + hour)));
      return { bar: barOf(call, facts, spot.alt), reason: call.reason };
    };
    const make = (): Bars => dayHours().map(hour => regionBar(weeks.map(one => launchBar(one, hour))));
    return days.of(`${day}|${choiceKey(choice)}`, make, [weeks, limitsKey(), dataVersion()]);
  });
}
