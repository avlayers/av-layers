/** The launches of a list, best first, and their hours. */
import { valueOf, type Reading } from '@av/feed';
import { viewBounds } from '@av/map';
import { RANK, type Box, type Spot } from '@av/pilot';
import { by } from '@av/sky/math';
import { assessAll, type Assessment } from '../core/assessment.ts';
import { SOON_BARS, type Bars } from '../core/bar.ts';
import { localBars } from '../core/bars.ts';
import { chosen, feed } from '../core/feed.ts';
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
/** `isMine`: saved launches, else those on the map. The forecasts of saved ones may be loaded in the rows for which `isLoaded` is true. */
export function rows(isMine: boolean, isLoaded: (row: number) => boolean): readonly Row[] {
  const spots = isMine ? S.saved : (valueOf(launchesHere()) ?? []);
  const assessments = assessAll(spots, row => isMine && isLoaded(row));
  const best = spots
    .map((spot, i) => ({ spot, assessment: assessments[i]! }))
    .sort(
      by(
        ({ assessment }) => RANK[assessment.call.verdict],
        ({ assessment }) => Number(assessment.call.soft),
        ({ assessment }) => -(assessment.facts?.hour.stars ?? 0)
      )
    )
    .slice(0, isMine ? undefined : MAX);
  for (const { spot } of best) register(spot);
  return best;
}
/** The hours of a launch in its time zone: from its point forecast if it is saved, else from the launches on the map. Null without data. */
export function barsFor(spot: Spot, day: number, isMine: boolean): Bars | null {
  if (isMine) return weekOf(spot).state === 'blank' ? null : localBars(spot, day);
  const weeks = feed().launchWeeks(mapBox(), chosen());
  if (weeks.state === 'loading') return SOON_BARS;
  const isKnown = valueOf(weeks)?.some(one => one.spot.id === spot.id);
  return isKnown ? localBars(spot, day) : null;
}
