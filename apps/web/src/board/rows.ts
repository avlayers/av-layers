/** The launches of a list, the best first, each with its hours. */
import { valueOf } from '@av/feed';
import { longest, RANK, type Spot } from '@av/pilot';
import { by } from '@av/sky/math';
import { SOON_BARS, type Bars } from '../core/bar.ts';
import { ownBars } from '../core/bars.ts';
import { starsOf } from '../core/stars.ts';
import { S } from '../core/state.ts';
import { chosen, feed, lookNow, viewBox, weekOf, type Look } from '../core/world.ts';
import { launchesInView } from '../map/launches.ts';

export interface Row {
  readonly spot: Spot;
  readonly look: Look;
  /** null: nobody has its hours. */
  readonly bars: Bars | null;
}
const MOST = 24;
/** The hours of a launch by its own clock: its own forecast for the pilot's launches, and what the maps know for all others. */
export function barsFor(spot: Spot, day: number, isMine: boolean): Bars | null {
  if (isMine) return weekOf(spot).state === 'blank' ? null : ownBars(spot, day);
  const weeks = feed().launchWeeks(viewBox(), chosen());
  if (weeks.state === 'loading') return SOON_BARS;
  const isKnown = valueOf(weeks)?.some(one => one.spot.id === spot.id);
  return isKnown ? ownBars(spot, day) : null;
}
/** Hours in a row that are in limits. */
function hoursOn(bars: Bars | null): number {
  const span = longest(
    (bars ?? []).map((bar, i) => [i, bar] as const),
    'ok'
  );
  return span ? span[1] - span[0] : -1;
}
/** `isMine`: the pilot's own launches, else those on the map. */
export function rows(isMine: boolean, day: number): readonly Row[] {
  const launches = isMine ? S.saved.map(spot => ({ spot, look: lookNow(spot) })) : launchesInView();
  return launches
    .map(({ spot, look }) => ({ spot, look, bars: barsFor(spot, day, isMine), stars: starsOf(look, spot) }))
    .sort(
      by(
        ({ look }) => RANK[look.call.verdict],
        ({ look }) => Number(look.call.soft),
        ({ stars }) => -stars,
        ({ bars }) => -hoursOn(bars)
      )
    )
    .slice(0, MOST);
}
