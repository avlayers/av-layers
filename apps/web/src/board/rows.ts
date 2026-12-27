/** The launches of a list, best first, and their hours. */
import { valueOf, type Reading } from '@av/feed';
import { isInBox, type Box, type Spot } from '@av/pilot';
import { assessAll, bestFirst, type Assessment } from '../core/assessment.ts';
import type { Bars } from '../core/bar.ts';
import { localBars } from '../core/bars.ts';
import { weekOf } from '../core/forecast.ts';
import { isWide, listWidth } from '../core/size.ts';
import { openPlace, S } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { isMapCovered, isMapMoving, viewScale, wholeBox } from '../core/view.ts';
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
let section: Box | null = null;
/** A list that opens has the launches that are on the map then. */
export function startList(): void {
  section = null;
}
/** The map with what is under a pane, but without what is under this list in the wide layout. */
function besideList(): Box {
  const box = wholeBox();
  const [x0, y0, x1, y1] = box;
  return isMapCovered() ? box : [x0 + listWidth() / viewScale(), y0, x1, y1];
}
/** The section of the list. Beside the map it stays while the app shows something that was opened in it. */
function sectionNow(): Box {
  const { x, y } = S.map;
  const stays = isWide() && isOwnSection() && section !== null && isInBox(section, [x, y]);
  if (!stays) section = besideList();
  return section!;
}
/** The order of the rows by launch. */
let order: ReadonlyMap<string, number> = new Map();
/** The hour that stands for a day: the middle of the lift. */
const PEAK = 14;
/**
 * The best first at the peak of the open day, so no row moves when the hour changes, and none while days are dragged or played, or while a launch
 * is open beside the list.
 */
function inOrder(all: readonly Row[]): readonly Row[] {
  const last = ({ spot }: Row): number => order.get(spot.id) ?? all.length;
  if (S.scrub || S.play || openPlace(S)) return all.toSorted((a, b) => last(a) - last(b));
  const spots = all.map(({ spot }) => spot);
  const atPeak = assessAll(spots, dayOf(S.t) * 24 + PEAK).map((assessment, i) => ({ assessment, row: all[i]! }));
  const sorted = atPeak.toSorted(bestFirst).map(({ row }) => row);
  order = new Map(sorted.map(({ spot }, i) => [spot.id, i]));
  return sorted;
}
/** The launches where the map last rested. While it moves, each new row would load a forecast. */
let rested: Reading<readonly Spot[]> | null = null;
/** What is known of the launches on the map. */
export function launchesHere(): Reading<readonly Spot[]> {
  if (!rested || !isMapMoving()) rested = readLaunches(sectionNow());
  return rested;
}
/** Whether the list has the saved launches. Beside the map it starts with those on the map. */
export const isSavedList = (): boolean => (S.board ?? (S.saved.length ? 'saved' : 'view')) === 'saved';
export interface Rows {
  readonly shown: readonly Row[];
  /** Number of further launches on the map. */
  readonly more: number;
}
/** `isSaved`: saved launches, else those on the map. At the hour of the map, which on a route is that of the wing. */
export function rows(isSaved: boolean): Rows {
  const spots = isSaved ? S.saved : (valueOf(launchesHere()) ?? []);
  const assessments = assessAll(spots, mapHour());
  const all = spots.map((spot, i) => ({ spot, assessment: assessments[i]! }));
  const shown = inOrder(all).slice(0, isSaved ? undefined : MAX);
  for (const { spot } of shown) register(spot);
  return { shown, more: spots.length - shown.length };
}
/** The hours of a launch in its time zone. Null without data. Loads the forecast of the launch. */
export const barsFor = (spot: Spot, day: number): Bars | null =>
  weekOf(spot).state === 'blank' ? null : localBars(spot, day);
