/** One hour of the launches in view, from map data. */
import { choiceKey, known, type Choice, type Feed, type Reading } from '@av/feed';
import type { Spot } from '@av/pilot';
import type { Hour } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { fullHour } from './clock.ts';
import { chosen, dataVersion, feed, viewFeed } from './feed.ts';
import { beforeDraw } from './run.ts';
import { viewArea } from './view.ts';

type Hours = ReadonlyMap<string, Hour | null>;
/** The hour on the map, the next one, which loads in advance, and those before them. */
const HELD = 4;
const answers = new Cache<string, Reading<Hours>>(HELD);
/* the feed is asked again in every draw, so it knows which data are visible */
beforeDraw(() => answers.clear());
/** The last hours that were read, by moment. */
const last = new Cache<string, { readonly from: Feed; readonly hours: Hours }>(HELD);
const momentOf = (ms: number, choice: Choice): string => `${ms}|${choiceKey(choice)}`;
/** The hours of all launches in view. */
export function launchHoursReading(t: number): Reading<Hours> {
  const ms = fullHour(t);
  const moment = momentOf(ms, chosen());
  const { box, step } = viewArea();
  const answer = answers.of([...box, step, moment, dataVersion()].join('|'), () =>
    viewFeed().launchHours(box, ms, chosen(), step)
  );
  const hours = known(answer);
  if (hours) last.put(moment, { from: viewFeed(), hours });
  return answer;
}
/** The hour of a launch as it is on the map. Undefined if it is not. Loads nothing. */
export function hourOnMap(id: string | undefined, ms: number, choice: Choice): Hour | undefined {
  const held = id === undefined ? undefined : last.get(momentOf(ms, choice));
  return held?.from === feed() ? (held.hours.get(id!) ?? undefined) : undefined;
}
/** The hour of a launch in view. Null without a forecast, undefined while it is loading. */
export function launchHour({ id }: Spot, t: number): Hour | null | undefined {
  const hours = known(launchHoursReading(t));
  return hours && hours.get(id);
}
