/** The left column of the wide layout: launches with their week. */
import type { Spot } from '@av/pilot';
import { Icon } from '@av/ui';
import { barsFor } from '../../board/rows.ts';
import { SevenDays, WeekRow } from '../../board/WeekRow.tsx';
import { assessAll } from '../../core/assessment.ts';
import { barsOf, soonBars, type Bars } from '../../core/bar.ts';
import { dayLabel } from '../../core/clock.ts';
import { regionBars } from '../../core/region.ts';
import { BIG } from '../../core/size.ts';
import { S } from '../../core/state.ts';
import { dayOf, weekDays } from '../../core/time.ts';
import { launchesInView } from '../../map/launches.ts';
import { mapStage } from '../../map/MapView.tsx';
import { useLoadedRows } from '../../parts/loadedRows.ts';
import { isSaved } from '../../places/known.ts';
import { YouButton } from '../YouButton.tsx';

/** Width of a week in the list, px. */
const WEEK_W = BIG.list - 8;
/** Least height of a row, px. */
const ROW_H = 58;
/** With fewer saved launches than `below`, launches on the map fill the list up to `max`. */
const FILL = { below: 6, max: 12 };
/** The launches on the map when it last rested. Each one in the list loads a week. */
let onMap: readonly Spot[] = [];
function shownLaunches(): readonly Spot[] {
  const all = new Map([...S.saved, ...(S.site ? [S.site] : [])].map(spot => [spot.id, spot]));
  if (all.size >= FILL.below) return [...all.values()];
  if (!mapStage()?.busy) onMap = launchesInView().map(({ spot }) => spot);
  for (const spot of onMap) all.set(spot.id, all.get(spot.id) ?? spot);
  return [...all.values()].slice(0, Math.max(FILL.max, S.saved.length + 1));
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
        <Icon id="globe" />
        On this map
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
  const { list, isLoaded } = useLoadedRows(ROW_H);
  const launches = shownLaunches();
  const isMine = (spot: Spot): boolean => spot.id === site?.id || isSaved(spot);
  const assessments = assessAll(launches, row => isLoaded(row) && isMine(launches[row]!));
  return (
    <>
      <div class="wide-top">
        <YouButton />
        <button class="wide-find" data-act="show:find" aria-label="Find">
          <Icon id="search" />
        </button>
      </div>
      <Days day={day} />
      <div data-scroll data-pane-page={pane === 'board' ? pane : undefined} ref={list}>
        <MapWeek day={day} />
        {launches.map((spot, i) => {
          const isOpen = spot.id === site?.id && pane !== 'route';
          const bars = (one: number) => (isLoaded(i) ? barsFor(spot, one, isMine(spot)) : soonBars());
          return (
            <div key={spot.id} data-open={isOpen ? '' : undefined}>
              <WeekRow spot={spot} assessment={assessments[i]!} w={WEEK_W} open={day} bars={bars} />
            </div>
          );
        })}
      </div>
    </>
  );
}
