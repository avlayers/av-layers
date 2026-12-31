/** The launches of a list, best first, and their hours. */
import { known, mapReading, ready, valueOf, type Reading } from '@av/feed';
import { isInBox, type Box, type Spot } from '@av/pilot';
import { assessAll, assessHour, assessPin, bestFirst, type Assessment } from '../core/assessment.ts';
import type { Bars } from '../core/bar.ts';
import { localBars } from '../core/bars.ts';
import { msOf } from '../core/clock.ts';
import { chosen, feed } from '../core/feed.ts';
import { detailVersion, loadedHourAt, weekOf } from '../core/forecast.ts';
import { launchHoursIn } from '../core/launchhours.ts';
import { isWide, listWidth } from '../core/size.ts';
import { S } from '../core/state.ts';
import { isMapCovered, isMapMoving, viewBox, viewScale, wholeBox } from '../core/view.ts';
import { isOwnSection } from '../map/camera.ts';
import { readLaunches } from '../map/launches.ts';
import { mapHour } from '../map/tools.ts';
import { register } from '../places/known.ts';

export interface Row {
  readonly spot: Spot;
  readonly assessment: Assessment;
}
/** Most launches of the map in the list. */
const MAX = 24;
/** The section of the map with the launches of the list. */
let section: Box | null = null;
/** A list that opens has the launches that are on the map then. */
export function startList(): void {
  section = null;
  order = null;
}
/** The map with what is under a pane, but without what is under this list in the wide layout. */
function besideList(): Box {
  const box = wholeBox();
  const [x0, y0, x1, y1] = box;
  return isMapCovered() ? box : [x0 + listWidth() / viewScale(), y0, x1, y1];
}
/** It stays while the map moves, because each new row would load a forecast, and beside the map while the app shows something in it. */
function sectionNow(): Box {
  const { x, y } = S.map;
  const stays = (box: Box): boolean => isMapMoving() || (isWide() && isOwnSection() && isInBox(box, [x, y]));
  if (!section || !stays(section)) section = besideList();
  return section;
}
/** The launch with the ring on the map: the open one, or the one that was open last. Its row is marked. */
export const chosenRow = (): string | undefined => (S.pane === 'launch' ? S.site : S.lastSite)?.id;
/** The place of each launch in the list, and the hour that it is for; null for a new list. */
let order: { readonly places: ReadonlyMap<string, number>; readonly t: number; readonly detail: number } | null = null;
/** For an hour that opens with a tap in the list, where no row may move. */
export function keepOrder(t: number): void {
  if (order) order = { ...order, t };
}
/**
 * The best first at the open hour. No row moves while an hour loads or while days are dragged or played, and none moves at the same hour: the order
 * is new for another hour and for other launches.
 */
function inOrder(all: readonly Row[]): readonly Row[] {
  const last = ({ spot }: Row): number => order?.places.get(spot.id) ?? all.length;
  const t = mapHour();
  const detail = detailVersion();
  const isWaiting = all.some(({ assessment }) => assessment.call.waiting);
  const isSame = order?.t === t && order.detail === detail && all.every(({ spot }) => order!.places.has(spot.id));
  if (order && (isWaiting || S.scrub || S.play || isSame)) return all.toSorted((a, b) => last(a) - last(b));
  if (isWaiting) return all;
  const sorted = all.toSorted(bestFirst);
  order = { places: new Map(sorted.map(({ spot }, i) => [spot.id, i])), t, detail };
  return sorted;
}
/** What is known of the launches on the map. */
export const launchesHere = (): Reading<readonly Spot[]> => readLaunches(sectionNow());
const holds = (box: Box, [x0, y0, x1, y1]: Box): boolean => isInBox(box, [x0, y0]) && isInBox(box, [x1, y1]);
/** They have the hours of their marks. Only those below the list, or in an earlier section, have hours of their own. */
function assessHere(spots: readonly Spot[], t: number): readonly Assessment[] {
  const box = sectionNow();
  const hours = known(launchHoursIn(holds(viewBox(), box) ? viewBox() : box, t));
  return spots.map(spot => assessPin(spot, t, hours));
}
/** Whether the list has the saved launches. It starts with them if there are any. */
export const isSavedList = (): boolean => (S.board ?? (S.saved.length ? 'saved' : 'view')) === 'saved';
export interface Rows {
  readonly shown: readonly Row[];
  /** Number of further launches on the map. */
  readonly more: number;
}
/** `isSaved`: saved launches, else those on the map. At the hour of the map, which on a route is that of the wing. */
export function rows(isSaved: boolean): Rows {
  const spots = isSaved ? S.saved : (valueOf(launchesHere()) ?? []);
  const assessments = (isSaved ? assessAll : assessHere)(spots, mapHour());
  const all = spots.map((spot, i) => ({ spot, assessment: assessments[i]! }));
  const shown = inOrder(all).slice(0, isSaved ? undefined : MAX);
  for (const { spot } of shown) register(spot);
  return { shown, more: spots.length - shown.length };
}
/** Whether the rows have seven days, as always beside the map. */
const hasWeeks = (): boolean => S.week || isWide();
/** The hours of a launch in its time zone. One day is from its whole forecast, seven days are from what loads for all rows at once. */
export function barsFor({ shown }: Rows, row: number, day: number): Reading<Bars> {
  const { spot } = shown[row]!;
  if (!hasWeeks()) {
    const own = weekOf(spot);
    return own.state === 'blank' ? own : ready(localBars(spot, day));
  }
  const among = shown.map(one => one.spot);
  const week = feed().launchWeek(spot, among, chosen(), msOf(S.t));
  return mapReading(week, hours =>
    localBars(spot, day, ms => assessHour(spot, loadedHourAt(spot, ms) ?? hours.at(ms)))
  );
}
