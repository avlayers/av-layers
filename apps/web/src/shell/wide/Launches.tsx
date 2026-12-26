/** The left column of the wide layout: launches with their week. */
import { Icon } from '@av/ui';
import { Foot, Names } from '../../board/parts.tsx';
import { barsFor, isSavedList, rows } from '../../board/rows.ts';
import { SevenDays, WeekRow } from '../../board/WeekRow.tsx';
import { barsOf, soonBars, type Bars } from '../../core/bar.ts';
import { hasRegion } from '../../core/bars.ts';
import { dayLabel } from '../../core/clock.ts';
import { regionBars } from '../../core/region.ts';
import { BIG } from '../../core/size.ts';
import { S } from '../../core/state.ts';
import { dayOf, weekDays } from '../../core/time.ts';
import { useLoadedRows } from '../../parts/loadedRows.ts';
import { SettingsButton } from '../SettingsButton.tsx';

/** Width of a week in the list, px. */
const WEEK_W = BIG.list - 8;
/** Least height of a row, px. */
const ROW_H = 58;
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
        All
      </b>
      <SevenDays id="map" name="All launches in view" w={WEEK_W} open={day} bars={barsOn} act={one => `day:${one}`} />
    </div>
  );
}
export function Launches() {
  const day = dayOf(S.t);
  const { site, pane } = S;
  const isSaved = isSavedList();
  const { list, isLoaded } = useLoadedRows(ROW_H);
  const all = rows(isSaved, isLoaded);
  return (
    <>
      <div class="wide-top">
        <SettingsButton />
        <button class="wide-find" data-act="show:search" aria-label="Search">
          <Icon id="search" />
        </button>
      </div>
      <Names isSaved={isSaved} />
      <Days day={day} />
      <div data-scroll data-pane-page={pane === 'board' ? pane : undefined} ref={list}>
        {!isSaved && hasRegion() && <MapWeek day={day} />}
        {all.shown.map(({ spot, assessment }, i) => {
          const isOpen = spot.id === site?.id && pane !== 'route';
          const bars = (one: number) => (isLoaded(i) ? barsFor(spot, one) : soonBars());
          return (
            <div key={spot.id} data-open={isOpen ? '' : undefined}>
              <WeekRow spot={spot} assessment={assessment} w={WEEK_W} open={day} bars={bars} />
            </div>
          );
        })}
        <Foot isSaved={isSaved} of={all} />
      </div>
    </>
  );
}
