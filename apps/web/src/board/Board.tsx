/** My launches, or every launch on the map: best first, one strip of hours each. By day when the week is open. */
import { valueOf } from '@av/feed';
import { liftInk } from '@av/sky';
import type { Spot, Verdict } from '@av/pilot';
import { longest, REASONS, sayCall } from '@av/pilot';
import { Chevrons, Fab, Icon, Mark, Svg } from '@av/ui';
import { launchBars, sayDay } from '../core/bars.ts';
import { define } from '../core/run.ts';
import { isDark, S } from '../core/state.ts';
import { DAYS, dayOf, FIRST_HOUR, hourOf, HOURS } from '../core/time.ts';
import {
  dayLabel,
  feed,
  isNow,
  kindOf,
  landingAt,
  landingWind,
  lookNow,
  viewBox,
  weekOf,
  type Look
} from '../core/world.ts';
import { openSpot, spotById } from '../core/places.ts';
import { LiveChip } from '../live/LivePage.tsx';
import { launchesInView } from '../map/scene.tsx';
import { blankStrip, NO_BAR, SOON_BARS, strip, type Bars } from '../paint/hills.ts';
import { starsOf } from '../layers/scenes.ts';
import type { PaneView } from '../shell/panes.ts';
import { LayersButton } from '../shell/App.tsx';

const RANK: Record<Verdict, number> = { ok: 0, care: 1, no: 2, unknown: 3 };
const MOST = 24;
const MARK = 52;
const LETTER = 7.4;
interface Row {
  readonly spot: Spot;
  readonly look: Look;
  readonly bars: Bars | null;
}

/** The hours of a launch: its own forecast for the pilot's launches, and what the maps' launch file says for all others. */
function barsFor(spot: Spot, day: number, mine: boolean): Bars | null {
  if (mine) return weekOf(spot).state === 'blank' ? null : launchBars(spot, day);
  const weeks = feed().launchWeeks(viewBox(), { model: S.model });
  return weeks.state === 'loading'
    ? SOON_BARS
    : valueOf(weeks)?.some(one => one.spot.id === spot.id)
      ? launchBars(spot, day)
      : null;
}
function rows(mine: boolean, day: number): readonly Row[] {
  const all = mine
    ? S.saved.map(spot => ({ spot, look: lookNow(spot) }))
    : launchesInView().map(({ spot, look: said }) => ({ spot, look: said }));
  const long = (bars: Bars | null): number => {
    const span =
      bars &&
      longest(
        bars.map((bar, i) => [i, bar] as const),
        'ok'
      );
    return span ? span[1] - span[0] : -1;
  };
  return all
    .map(one => ({ ...one, bars: barsFor(one.spot, day, mine), stars: starsOf(one.look, one.spot) }))
    .sort(
      (a, b) =>
        RANK[a.look.call.verdict] - RANK[b.look.call.verdict] ||
        Number(a.look.call.soft) - Number(b.look.call.soft) ||
        b.stars - a.stars ||
        long(b.bars) - long(a.bars)
    )
    .slice(0, MOST);
}
const say = ({ name }: Spot, { call }: Look): string => `${name}, ${sayCall(call)}`;
const Lift = ({ look: { call, facts }, size }: { readonly look: Look; readonly size: number }) => {
  const climb = facts?.climb ?? 0;
  return climb >= 0.35 && (call.verdict === 'ok' || call.verdict === 'care') ? (
    <Chevrons climb={climb} size={size} color={liftInk(climb, isDark())} />
  ) : null;
};
/** The wind at the landing, as hours of its own. */
const landingBars = (spot: Spot, day: number): Bars =>
  HOURS.map(hour => {
    const wind = landingWind(spot, day * 24 + hour);
    const most = S.limits.land;
    return wind
      ? {
          ...NO_BAR,
          verdict: wind.speed > most * 1.35 ? 'no' : wind.speed > most ? 'care' : 'ok',
          height: wind.speed > most * 1.35 ? 0 : 0.6
        }
      : NO_BAR;
  });

function DayRow({ spot, look: said, bars, w, day }: Row & { readonly w: number; readonly day: number }) {
  const wide = w - MARK;
  const landing = S.pair && !spot.flat ? landingAt(spot) : null;
  const id = spot.id.replace(/\W/g, '');
  return (
    <button
      class="board-row"
      data-act={`open:${spot.id}`}
      aria-label={say(spot, said)}
      data-pair={landing ? '' : undefined}
    >
      <Mark kind={kindOf(said.call)} size={26} soft={said.call.soft} />
      <span
        class="board-hours"
        style={{ '--at': `${(((hourOf(S.t) - FIRST_HOUR + 0.5) / HOURS.length) * 100).toFixed(2)}%` }}
      >
        <b>
          {spot.name}
          {S.words && said.call.reason && <small> {REASONS[said.call.reason].name}</small>}
        </b>
        <em>
          {isNow() && <LiveChip spot={spot} />}
          <Lift look={said} size={18} />
        </em>
        <Svg
          of={
            bars
              ? strip(bars, wide, 42, { top: 17, sky: 17, signs: true, label: spot.name.length * LETTER })
              : blankStrip(`board-${id}`, wide, 42, { top: 18 })
          }
        />
        {landing && (
          <i>
            <Svg
              of={
                landing.state === 'blank'
                  ? blankStrip(`pair-${id}`, wide, 14)
                  : strip(landingBars(spot, day), wide, 14, { top: 3, sky: null, thick: 2 })
              }
            />
          </i>
        )}
        <s />
      </span>
    </button>
  );
}
export function WeekRow({
  spot,
  look: said,
  w,
  day,
  mine
}: Row & { readonly w: number; readonly day: number; readonly mine: boolean }) {
  return (
    <div class="board-week">
      <button data-act={`open:${spot.id}`} aria-label={say(spot, said)}>
        <Mark kind={kindOf(said.call)} size={19} soft={said.call.soft} />
        <b>{spot.name}</b>
        <Lift look={said} size={17} />
      </button>
      <SevenDays
        w={w}
        day={day}
        name={spot.name}
        act={i => `cell:${spot.id},${i}`}
        bars={i => barsFor(spot, i, mine)}
        id={spot.id}
      />
    </div>
  );
}
/** Seven little days in a row; a tap opens one. */
export function SevenDays({
  w,
  day,
  name,
  act,
  bars,
  id
}: {
  readonly w: number;
  readonly day: number;
  readonly name: string;
  readonly act: (day: number) => string;
  readonly bars: (day: number) => Bars | null;
  readonly id: string;
}) {
  const own = (w - 8) / DAYS;
  return (
    <div class="seven">
      {Array.from({ length: DAYS }, (_, i) => {
        const hours = bars(i);
        return (
          <button
            key={i}
            aria-pressed={i === day}
            data-act={act(i)}
            aria-label={`${name}, ${dayLabel(i).long}: ${hours ? sayDay(hours) : 'not known'}`}
          >
            <Svg
              of={
                hours
                  ? strip(hours, own, 27, { left: 3, right: 3, bottom: 2.5, top: 6, thick: 2, line: 1.2 })
                  : blankStrip(`seven-${id.replace(/\W/g, '')}-${i}`, own, 27, { sign: i === 3 })
              }
            />
          </button>
        );
      })}
    </div>
  );
}

function Board({ w }: { readonly w: number }) {
  const mine = S.board === 'mine';
  const day = dayOf(S.t);
  const list = rows(mine, day);
  return (
    <>
      <div class="board-names">
        <button aria-pressed={mine} data-act="list:mine">
          Mine
        </button>
        <button aria-pressed={!mine} data-act="list:view">
          On this map
        </button>
        <span />
        {!S.week && (
          <button aria-pressed={S.pair} data-act="pair" aria-label="Landing wind under each launch">
            Landing
          </button>
        )}
        <button data-act="show:find" aria-label="Add a launch">
          <Icon id="plus" size={21} weight={2.6} />
        </button>
      </div>
      <div class="board-list" data-list data-scroll>
        {list.map(row =>
          S.week ? (
            <WeekRow key={row.spot.id} {...row} w={w} day={day} mine={mine} />
          ) : (
            <DayRow key={row.spot.id} {...row} w={w} day={day} />
          )
        )}
        {!list.length && (
          <button class="board-none" data-act="show:find" aria-label="Add a launch">
            <Icon id="star" size={30} />
            <Icon id="plus" size={22} weight={2.6} />
          </button>
        )}
      </div>
    </>
  );
}
define({
  board() {
    S.pane = S.pane === 'board' ? null : 'board';
    S.page = null;
    S.week = S.tall = false;
  },
  list(which) {
    S.board = which === 'view' ? 'view' : 'mine';
  },
  pair() {
    S.pair = !S.pair;
  },
  /** One launch on one day, from the rows of the week. */
  cell(text) {
    const at = text.lastIndexOf(',');
    const spot = spotById(text.slice(0, at));
    S.t = Number(text.slice(at + 1)) * 24 + hourOf(S.t);
    if (spot) openSpot(spot);
  }
});
export const boardPane: PaneView = {
  Body: Board,
  Low: () => (
    <>
      <div data-side="left">
        <Fab act="board" icon="star" label="My launches" on />
      </div>
      <div>
        <LayersButton />
      </div>
    </>
  )
};
