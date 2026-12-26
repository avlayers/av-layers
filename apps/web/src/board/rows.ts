/** The launches of a list, best first, and their hours. */
import { valueOf, type Reading } from '@av/feed';
import { viewBounds } from '@av/map';
import type { Box, Spot } from '@av/pilot';
import { assessAll, bestFirst, type Assessment } from '../core/assessment.ts';
import { soonBars, type Bars } from '../core/bar.ts';
import { localBars } from '../core/bars.ts';
import { chosen, viewFeed } from '../core/feed.ts';
import { weekOf } from '../core/forecast.ts';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { viewBox } from '../core/view.ts';
import { readLaunches } from '../map/launches.ts';
import { mapStage } from '../map/MapView.tsx';
import { barHeight } from '../parts/pane/index.ts';
import { register } from '../places/known.ts';

export interface Row {
  readonly spot: Spot;
  readonly assessment: Assessment;
}
/** Most launches of the map in the list. */
const MAX = 24;
/** The map without the pane, so the list does not change while the pane is pulled up. */
function mapBox(): Box {
  const stage = mapStage();
  if (!stage || isWide()) return viewBox();
  const { w, h } = stage.size;
  return viewBounds(S.map, { w, h, below: barHeight() });
}
/** What is known of the launches on the map. */
export const launchesHere = (): Reading<readonly Spot[]> => readLaunches(mapBox());
interface Rows {
  readonly shown: readonly Row[];
  /** Number of further launches on the map. */
  readonly more: number;
}
/** `isSaved`: saved launches, else those on the map. The forecasts of saved ones may be loaded in the rows for which `isLoaded` is true. */
export function rows(isSaved: boolean, isLoaded: (row: number) => boolean): Rows {
  const spots = isSaved ? S.saved : (valueOf(launchesHere()) ?? []);
  const assessments = assessAll(spots, row => isSaved && isLoaded(row));
  const shown = spots
    .map((spot, i) => ({ spot, assessment: assessments[i]! }))
    .sort(bestFirst)
    .slice(0, isSaved ? undefined : MAX);
  for (const { spot } of shown) register(spot);
  return { shown, more: spots.length - shown.length };
}
/** The hours of a launch in its time zone: from its point forecast if it is saved, else from the launches on the map. Null without data. */
export function barsFor(spot: Spot, day: number, isSaved: boolean): Bars | null {
  if (isSaved) return weekOf(spot).state === 'blank' ? null : localBars(spot, day);
  const weeks = viewFeed().launchWeeks(mapBox(), chosen());
  if (weeks.state === 'loading') return soonBars();
  const isKnown = valueOf(weeks)?.some(one => one.spot.id === spot.id);
  return isKnown ? localBars(spot, day) : null;
}
