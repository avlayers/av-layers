/** One hour of the launches in view, from map data. */
import { choiceKey, known, type Choice, type Feed, type Reading } from '@av/feed';
import type { Spot } from '@av/pilot';
import type { Hour } from '@av/sky';
import { fullHour } from './clock.ts';
import { chosen, dataVersion, feed, viewFeed } from './feed.ts';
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
interface Shown {
  readonly from: Feed;
  readonly moment: string;
  readonly hours: ReadonlyMap<string, Hour | null>;
}
/** The last hours on the map, by launch. */
let shown: Shown | null = null;
const momentOf = (ms: number, choice: Choice): string => `${ms}|${choiceKey(choice)}`;
function inView(t: number): InView['answer'] {
  const ms = fullHour(t);
  const key = [...viewBox(), ms, S.model, dataVersion()].join('|');
  if (cached?.key !== key) cached = { key, answer: viewFeed().launchHours(viewBox(), ms, chosen()) };
  const hours = known(cached.answer);
  if (hours) shown = { from: viewFeed(), moment: momentOf(ms, chosen()), hours };
  return cached.answer;
}
/** The hour of a launch as it is on the map. Undefined if it is not. Loads nothing. */
export function hourOnMap(id: string | undefined, ms: number, choice: Choice): Hour | undefined {
  if (id === undefined || shown?.moment !== momentOf(ms, choice) || shown.from !== feed()) return undefined;
  return shown.hours.get(id) ?? undefined;
}
/** The hour of a launch in view. Null without a forecast, undefined while it is loading. */
export function launchHour({ id }: Spot, t: number): Hour | null | undefined {
  const hours = known(inView(t));
  return hours && hours.get(id);
}
/** The state of the hours of all launches in view. */
export const launchHoursReading = (t: number): Reading<unknown> => inView(t);
