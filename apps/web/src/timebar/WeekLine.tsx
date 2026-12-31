/** The time bar of a wide screen: all seven days in one row. */
import { clamp, f } from '@av/air/math';
import { asSlider, drawing, path, placed, rect, widthOf, words } from '@av/sky/svg';
import type { IconName } from '@av/tokens/icons';
import { blankAt, hatch, Svg } from '@av/ui';
import { barsOf, GLIDE_DOWN, liftIn, noBars, type Bars } from '../core/bar.ts';
import { dayBars, openBar, passingT } from '../core/bars.ts';
import { clockNow, dayLabel, dayText, nowT } from '../core/clock.ts';
import {
  endScrub,
  firstBarDay,
  holdDays,
  moveHours,
  pickDay,
  scrubTo,
  shownT,
  startScrub,
  stopPlay
} from '../core/clockwork.ts';
import { whyMissing, type Lack } from '../core/lack.ts';
import { S } from '../core/state.ts';
import { dayHours, dayOf, DAYS, firstHour, hourAtOffset, hourOf, lastHour, offsetOf } from '../core/time.ts';
import { explain, slider, type Touch } from '../core/touch.ts';
import { trendOf, type Trend } from '../core/trend.ts';
import { hillAt, hills, hourNumbers, NUMBERS, signs, verdicts, type Tall } from '../paint/hills.ts';
import { weather } from '../paint/weather.ts';
import { useBeat, useWidth } from '../parts/hooks.ts';
import { goneArt, markerArt, nowStep, passingArt } from './art.ts';
import { same } from './pages.ts';
import { PlayButton } from './PlayButton.tsx';
import { dayWords, hourWords, openWords } from './words.ts';

/** Gap between two days, height of the names, ground line and height of the row, px. */
const GAP = 20;
const TOP = 22;
const FLOOR = TOP + 50;
const HIGH = FLOOR + 4;
/** The middle of the verdict line below the ground line. */
const LINE = 2;
/** Hours with a number, on narrow and on wide days, and the width of an hour between the two, px. */
const FEW = [9, 15];
const MANY = [6, 9, 12, 15, 18, 21];
const WIDE_HOUR = 8.5;
/** The number of the open hour covers the others up to this distance, px. */
const COVERED = 21;
const tall: Tall = height => (height < GLIDE_DOWN ? 12 : 15 + liftIn(height) * 30);

/** Width of a day and of an hour, and the left edge of a day, px. */
const measuresOf = (w: number) => {
  const day = (w - GAP * (DAYS - 1)) / DAYS;
  return { day, hour: day / dayHours().length, left: (page: number) => page * (day + GAP) };
};

interface DayView {
  readonly bars: Bars;
  /** Why it has no data; null if it has. */
  readonly why: Lack | null;
  readonly turn: Trend;
}
/** An arrow after the name of a day that got better or worse. */
const turnArt = (x: number, turn: Trend): string =>
  placed({ x, y: TOP - 12 }, path('day-turn', turn > 0 ? 'M-4.5 3.5h9L0 -3.5z' : 'M-4.5 -3.5h9L0 3.5z'));
function nameArt(x: number, day: number, isOpen: boolean, turn: Trend): string {
  const { isWeekend } = dayLabel(day);
  const text = dayText(day);
  const name = words('day-name', x + 2, TOP - 7, text, { size: 'sm', open: isOpen, weekend: isWeekend });
  return turn ? name + turnArt(x + 11 + widthOf(text, 'sm'), turn) : name;
}
/** The hours with a number beside the open one. */
const numbered = (hour: number): readonly number[] =>
  (hour < WIDE_HOUR ? FEW : MANY).filter(at => Math.abs(at - hourOf(S.t)) * hour > COVERED);
const numbersArt = (bars: Bars, x: number, hour: number): string =>
  hourNumbers(
    numbered(hour)
      .filter(at => dayHours().includes(at))
      .map(at => ({ hour: at, x: x + offsetOf(at) * hour, bar: bars[at - firstHour()] })),
    { y: FLOOR - 4, size: 'xs' }
  );

function daysArt(days: readonly DayView[], w: number, first: number, open: number): string {
  const { day: dayW, hour, left } = measuresOf(w);
  const now = nowT();
  return days
    .map(({ bars, why, turn }, i) => {
      const x = left(i);
      const day = first + i;
      const isOpen = day === open;
      const row = { x0: x, w: hour, floor: FLOOR, tall };
      const card = isOpen ? rect('day-card', { x: x - 3, y: -4, width: dayW + 6, height: HIGH + 8, round: 9 }) : '';
      const box = { x, y: TOP + 1, width: dayW, height: 28 };
      const empty = (icon: IconName): string => (isOpen ? blankAt(`week-${i}`, box, icon) : hatch(`week-${i}`, box));
      const hours = why
        ? empty(why.icon)
        : weather(bars, x, hour, TOP - 2, FLOOR) + hills(bars, row) + verdicts(bars, row, LINE);
      const over = offsetOf(clamp(hourOf(now), firstHour() - 0.5, lastHour() + 0.5)) * hour;
      /* all reasons and the hours only for the open day */
      const known = isOpen
        ? signs(bars, row, { foot: NUMBERS }) + numbersArt(bars, x, hour)
        : signs(bars, row, { isBrief: true });
      const more = why ? '' : known;
      const past = { x, y: TOP - 3, width: over, height: FLOOR - TOP + 3 };
      const gone = day === dayOf(now) ? goneArt(past, isOpen ? 'card' : 'bar') : '';
      return card + nameArt(x, day, isOpen, turn) + hours + more + gone;
    })
    .join('');
}

interface CachedWeek {
  readonly w: number;
  readonly first: number;
  readonly open: number;
  readonly numbers: string;
  readonly now: number;
  readonly date: string;
  readonly hours: readonly number[];
  readonly days: readonly DayView[];
  readonly art: string;
}
const sameDays = (a: readonly DayView[], b: readonly DayView[]): boolean =>
  a.length === b.length &&
  a.every((day, i) => day.turn === b[i]!.turn && day.why?.icon === b[i]!.why?.icon && same(day.bars, b[i]!.bars));
/** The days, drawn again only when one of them changes. While the hour changes mostly the marker moves alone. */
let drawn: CachedWeek | null = null;
function daysNow(w: number, first: number, open: number): { readonly days: readonly DayView[]; readonly art: string } {
  const days = Array.from({ length: DAYS }, (_, i): DayView => {
    const reading = dayBars(first + i);
    return { bars: barsOf(reading), why: whyMissing(reading), turn: trendOf(first + i) };
  });
  const numbers = numbered(measuresOf(w).hour).join();
  const now = nowStep();
  const date = clockNow().date(first);
  const hours = dayHours();
  if (
    drawn?.w === w &&
    drawn.first === first &&
    drawn.open === open &&
    drawn.numbers === numbers &&
    drawn.now === now &&
    drawn.date === date &&
    drawn.hours === hours &&
    sameDays(drawn.days, days)
  )
    return { days, art: drawn.art };
  const art = drawing('strip', { width: w, height: HIGH }, daysArt(days, w, first, open));
  drawn = { w, first, open, numbers, now, date, hours, days, art };
  return { days, art };
}
export function WeekLine() {
  useBeat();
  const [ref, w] = useWidth<HTMLDivElement>(1180);
  const open = dayOf(S.t);
  const first = firstBarDay();
  const { days, art } = daysNow(w, first, open);
  const { hour, left } = measuresOf(w);
  const pageOf = (at: number): number => clamp(dayOf(at) - first, 0, DAYS - 1);
  const xAt = (at: number): number => left(pageOf(at)) + offsetOf(hourOf(at)) * hour;
  const t = shownT();
  const x = xAt(t);
  const hill = hillAt(days[pageOf(t)]!.bars, offsetOf(hourOf(t)), tall);
  const passing = passingT();
  const markers =
    (passing === null ? '' : placed({ x: xAt(passing) }, passingArt(FLOOR))) +
    placed({ x }, markerArt(hourOf(S.t), { hill, floor: FLOOR }));
  return (
    <div class="weekline">
      <PlayButton size="lg" />
      <div
        class="weekline-days"
        ref={ref}
        data-slide={`weekline:${w}`}
        data-explain="weekline"
        {...asSlider({
          label: 'Day and hour',
          now: (open - first) * 24 + hourOf(S.t),
          range: [firstHour(), (DAYS - 1) * 24 + lastHour()],
          text: openWords(openBar(days[open - first]?.bars ?? noBars()))
        })}
        style={{ '--marker': f(x) }}
      >
        <Svg of={art} />
        <Svg of={drawing('wing-over', { width: w, height: HIGH }, markers)} />
      </div>
    </div>
  );
}

/** The day and the hour at a position, 0 to 1, in a row that is `w` wide. */
function timeAt(share: number, w: number): readonly [day: number, hour: number] {
  const { day, hour, left } = measuresOf(w);
  const x = share * w;
  const page = clamp(Math.floor((x + GAP / 2) / (day + GAP)), 0, DAYS - 1);
  return [firstBarDay() + page, hourAtOffset((x - left(page)) / hour)];
}
const isName = (y: number): boolean => y * HIGH < TOP - 3;
/** The touch started on the names of the days: it picks a day and keeps the hour. */
let isOnNames = false;
const pull = (touch: Touch): void => (isOnNames ? pickDay(touch.x) : scrubTo(...timeAt(touch.x, Number(touch.arg))));
slider('weekline', {
  start(touch) {
    isOnNames = isName(touch.y);
    if (isOnNames) {
      stopPlay();
      holdDays(true);
    } else startScrub();
    pull(touch);
  },
  move: pull,
  end() {
    if (isOnNames) holdDays(false);
    else endScrub();
  },
  step: moveHours
});
explain('weekline', (clientX, clientY, el) => {
  const { left, top, width, height } = el.getBoundingClientRect();
  const [day, hour] = timeAt((clientX - left) / width, width);
  return isName((clientY - top) / height) ? dayWords(day) : hourWords(day, hour);
});
