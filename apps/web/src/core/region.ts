/** All launches in view as one bar per hour: the share that is flyable, the lift, the weather, and the main reason against it. */
import { mapReading, type Choice, type LaunchWeek, type Reading } from '@av/feed';
import { isFlyable, REASONS, type Reason, type Verdict } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { clamp } from '@av/sky/math';
import { assessHour } from './assessment.ts';
import { barOf, NO_BAR, type Bar, type Bars } from './bar.ts';
import { msOf } from './clock.ts';
import { chosen, dataVersion, viewFeed } from './feed.ts';
import { joined } from './launchhours.ts';
import { limitsKey } from './limits.ts';
import { dayHours } from './time.ts';
import { viewBox } from './view.ts';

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
function regionBar(all: readonly LaunchBar[]): Bar {
  const launches = all.filter(({ bar }) => bar.verdict !== 'unknown');
  if (!launches.length) return NO_BAR;
  const share: Share = test => launches.filter(({ bar }) => test(bar)).length / launches.length;
  const lift = (of: Verdict): number =>
    launches.reduce((sum, { bar }) => sum + (bar.verdict === of ? bar.height : 0), 0) / launches.length;
  const verdict = regionVerdict(
    share(bar => bar.verdict === 'ok'),
    share(bar => bar.verdict === 'care')
  );
  const reason = verdict === 'ok' ? null : mainReason(launches);
  /* those that make the region flyable. It is sure if they are enough whatever the forecast of the others is */
  const flyable = launches.filter(({ bar }) => (verdict === 'ok' ? bar.verdict === 'ok' : isFlyable(bar.verdict)));
  const isSure = flyable.some(({ bar }) => !bar.soft) && flyable.length >= FLYABLE * all.length;
  return {
    verdict,
    soft: verdict !== 'no' && !isSure,
    height: verdict === 'no' ? 0 : clamp(lift('ok') + 0.5 * lift('care'), 0.16, 1),
    sky: regionSky(share),
    sign: reason ? REASONS[reason].icon : null,
    name: reason ? REASONS[reason].name : ''
  };
}

const days = new Cache<number, Bars>(14);
export function regionBars(day: number, choice: Choice = chosen()): Reading<Bars> {
  return mapReading(viewFeed().launchWeeks(viewBox(), choice), weeks => {
    const launchBar = ({ spot, week, landing }: LaunchWeek, hour: number): LaunchBar => {
      const ms = msOf(day * 24 + hour);
      const below = landing && { alt: landing.alt, hour: landing.week.at(ms) };
      const { call, facts } = assessHour(spot, joined(week.at(ms), below));
      return { bar: barOf(call, facts, spot.alt), reason: call.reason };
    };
    const make = (): Bars => dayHours().map(hour => regionBar(weeks.map(one => launchBar(one, hour))));
    return days.of(day, make, [weeks, limitsKey(), dataVersion()]);
  });
}
