/** The left of a big screen: every launch of the pilot, day by day. */
import type { Spot } from '@av/pilot';
import { Icon } from '@av/ui';
import { barsFor } from '../../board/rows.ts';
import { SevenDays, WeekRow } from '../../board/WeekRow.tsx';
import { barsOf, SOON_BARS, type Bars } from '../../core/bar.ts';
import { regionBars } from '../../core/bars.ts';
import { BIG } from '../../core/size.ts';
import { S } from '../../core/state.ts';
import { dayOf, weekDays } from '../../core/time.ts';
import { dayLabel, listLooks } from '../../core/world.ts';
import { launchesInView } from '../../map/launches.ts';
import { mapStage } from '../../map/MapView.tsx';
import { useLoadedRows } from '../../parts/loadedRows.ts';
import { isSaved } from '../../places/known.ts';
import { YouButton } from '../YouButton.tsx';

/** Width of a week in the list, px. */
const WEEK_W = BIG.list - 8;
/** Least height of a row, px. */
const ROW_H = 58;
/** With fewer launches of the pilot's own than this, those on the map fill the list up to `most`. */
const FILL = { below: 6, most: 12 };
/** Launches on the map since it last came to rest: each in the list asks for its whole week. */
let onMap: readonly Spot[] = [];
function shownLaunches(): readonly Spot[] {
  const all = new Map([...S.saved, ...(S.site ? [S.site] : [])].map(spot => [spot.id, spot]));
  if (all.size >= FILL.below) return [...all.values()];
  if (!mapStage()?.busy) onMap = launchesInView().map(({ spot }) => spot);
  for (const spot of onMap) all.set(spot.id, all.get(spot.id) ?? spot);
  return [...all.values()].slice(0, Math.max(FILL.most, S.saved.length + 1));
}
const Days = ({ day }: { readonly day: number }) => (
  <div class="wide-days">
    {weekDays(day).map(one => (
      <button key={one} data-act={`day:${one}`} aria-current={one === day ? 'true' : undefined}>
        {dayLabel(one).short}
      </button>
    ))}
  </div>
);
function barsOn(day: number): Bars | null {
  const bars = regionBars(day);
  return bars.state === 'blank' ? null : barsOf(bars);
}
function MapWeek({ day }: { readonly day: number }) {
  return (
    <div class="board-week">
      <b class="wide-map">
        <Icon id="globe" size={20} weight={2.1} />
        This map
      </b>
      <SevenDays
        id="map"
        name="All launches on this map"
        w={WEEK_W}
        open={day}
        bars={barsOn}
        act={one => `day:${one}`}
      />
    </div>
  );
}
export function Launches() {
  const day = dayOf(S.t);
  const { site, pane } = S;
  const launches = shownLaunches();
  const looks = listLooks(launches);
  const { isLoaded, onScroll } = useLoadedRows(ROW_H);
  return (
    <>
      <div class="wide-top">
        <YouButton />
        <button class="wide-find" data-act="show:find" aria-label="Find">
          <Icon id="search" size={22} weight={2.2} />
        </button>
      </div>
      <Days day={day} />
      <div data-scroll onScroll={onScroll}>
        <MapWeek day={day} />
        {launches.map((spot, i) => {
          const isOpen = spot.id === site?.id;
          const isMine = isOpen || isSaved(spot);
          const bars = (one: number) => (isLoaded(i) ? barsFor(spot, one, isMine) : SOON_BARS);
          return (
            <div key={spot.id} data-open={isOpen && pane !== 'route' ? '' : undefined}>
              <WeekRow spot={spot} look={looks[i]!} w={WEEK_W} open={day} bars={bars} />
            </div>
          );
        })}
      </div>
    </>
  );
}
