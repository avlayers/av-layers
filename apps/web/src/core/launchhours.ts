/** One hour of the launches in view, from map data. */
import { known, type Reading } from '@av/feed';
import type { Spot } from '@av/pilot';
import type { Hour } from '@av/sky';
import { fullHour } from './clock.ts';
import { chosen, dataVersion, viewFeed } from './feed.ts';
import { beforeDraw } from './run.ts';
import { S } from './state.ts';
import { viewBox } from './view.ts';

interface InView {
  readonly key: string;
  readonly answer: Reading<ReadonlyMap<string, Hour | null>>;
}
let cached: InView | null = null;
/* the feed is asked again in every draw, so it knows which data are visible */
beforeDraw(() => {
  cached = null;
});
function inView(t: number): InView['answer'] {
  const ms = fullHour(t);
  const key = [...viewBox(), ms, S.model, dataVersion()].join('|');
  if (cached?.key !== key) cached = { key, answer: viewFeed().launchHours(viewBox(), ms, chosen()) };
  return cached.answer;
}
/** The hour of a launch in view. Null without a forecast, undefined while it is loading. */
export function launchHour({ id }: Spot, t: number): Hour | null | undefined {
  const hours = known(inView(t));
  return hours && hours.get(id);
}
/** The state of the hours of all launches in view. */
export const launchHoursReading = (t: number): Reading<unknown> => inView(t);
