/** Launches of a list, best first, and their hours. */
import { valueOf } from '@av/feed';
import { RANK, type Spot } from '@av/pilot';
import { by } from '@av/sky/math';
import { SOON_BARS, type Bars } from '../core/bar.ts';
import { ownBars } from '../core/bars.ts';
import { S } from '../core/state.ts';
import { chosen, feed, listLooks, viewBox, weekOf, type Look } from '../core/world.ts';
import { launchesInView } from '../map/launches.ts';

export interface Row {
  readonly spot: Spot;
  readonly look: Look;
}
const MOST = 24;
function savedLaunches(): readonly Row[] {
  const looks = listLooks(S.saved);
  return S.saved.map((spot, i) => ({ spot, look: looks[i]! }));
}
/** `isMine`: saved launches, else those on the map. */
export function rows(isMine: boolean): readonly Row[] {
  const launches = isMine ? savedLaunches() : launchesInView();
  return [...launches]
    .sort(
      by(
        ({ look }) => RANK[look.call.verdict],
        ({ look }) => Number(look.call.soft),
        ({ look }) => -(look.facts?.hour.stars ?? 0)
      )
    )
    .slice(0, MOST);
}
/** Hours of a launch by its own clock: from its point forecast if it is saved, else from the launches on the map. null without data. */
export function barsFor(spot: Spot, day: number, isMine: boolean): Bars | null {
  if (isMine) return weekOf(spot).state === 'blank' ? null : ownBars(spot, day);
  const weeks = feed().launchWeeks(viewBox(), chosen());
  if (weeks.state === 'loading') return SOON_BARS;
  const isKnown = valueOf(weeks)?.some(one => one.spot.id === spot.id);
  return isKnown ? ownBars(spot, day) : null;
}
