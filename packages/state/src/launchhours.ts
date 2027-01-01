/** One hour of the launches in view, from map data. */
import { choiceKey, known, standIn, type Choice, type Feed, type Reading } from '@av/feed';
import type { Box, Spot } from '@av/pilot';
import type { Hour } from '@av/air';
import { Cache } from '@av/air/cache';
import { fullHour } from './clock.ts';
import { chosen, dataVersion, feed, isOnline, viewFeed } from './feed.ts';
import { render } from './frames.ts';
import { beforeDraw } from './run.ts';
import { S } from './state.ts';
import { viewArea } from './view.ts';

type Hours = ReadonlyMap<string, Hour | null>;
/** The hour on the map, those that load in advance (map/ahead.ts in the web app), and some before them. */
const HELD = 32;
const answers = new Cache<string, Reading<Hours>>(HELD);
/** A drag crosses a launch hour in about 180 ms. Wait for a pause or release before loading missing pins. */
const DWELL_MS = 240;
let scrubHour = NaN;
let dwell: ReturnType<typeof setTimeout> | undefined;
beforeDraw(() => {
  answers.clear();
  if (!S.scrub) {
    scrubHour = S.t;
    clearTimeout(dwell);
    dwell = undefined;
  }
});
function heldOnly(): boolean {
  if (!S.scrub || !isOnline()) return false;
  if (scrubHour !== S.t) {
    scrubHour = S.t;
    clearTimeout(dwell);
    dwell = setTimeout(() => {
      dwell = undefined;
      render();
    }, DWELL_MS);
  }
  return dwell !== undefined;
}
/** The last hours that were read, by moment. */
const last = new Cache<string, { readonly from: Feed; readonly hours: Hours }>(HELD);
const momentOf = (ms: number, choice: Choice): string => `${ms}|${choiceKey(choice)}`;
/** A view in steps of about an eighth of its size, so most frames of a movement have the launches of the one before. */
export function inSteps([x0, y0, x1, y1]: Box): Box {
  const step = 2 ** Math.floor(Math.log2(Math.max(x1 - x0, y1 - y0) / 8));
  return [
    Math.floor(x0 / step) * step,
    Math.floor(y0 / step) * step,
    Math.ceil(x1 / step) * step,
    Math.ceil(y1 / step) * step
  ];
}
/** The hours of all launches in a part of the land, read like those of the map. */
export function launchHoursIn(exact: Box, t: number): Reading<Hours> {
  const ms = fullHour(t);
  const { step } = viewArea();
  const box = inSteps(exact);
  const held = heldOnly();
  return answers.of([...box, step, momentOf(ms, chosen()), dataVersion(), held].join('|'), () =>
    viewFeed().launchHours(box, ms, chosen(), step, held)
  );
}
/** The hours of all launches in view. */
export function launchHoursReading(t: number): Reading<Hours> {
  const answer = launchHoursIn(viewArea().box, t);
  const hours = known(answer);
  if (hours) last.put(momentOf(fullHour(t), chosen()), { from: viewFeed(), hours });
  return answer;
}
/** The hour of a launch as it is on the map. Undefined if it is not. Loads nothing. */
export function hourOnMap(id: string | undefined, ms: number, choice: Choice): Hour | undefined {
  const held = id === undefined ? undefined : last.get(momentOf(ms, choice));
  return held?.from === feed() ? standIn(held.hours.get(id!)) : undefined;
}
/** The hour of a launch in view. Null without a forecast, undefined while it is loading. */
export function launchHour({ id }: Spot, t: number): Hour | null | undefined {
  const hours = known(launchHoursReading(t));
  return hours && hours.get(id);
}
