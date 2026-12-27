/** The time bar of a wide screen: all seven days in one row. */
import { useRef } from 'preact/hooks';
import { clamp, f } from '@av/sky/math';
import { asSlider, drawing, path, placed, rect, widthOf, words } from '@av/sky/svg';
import { blankAt, hatch, Svg } from '@av/ui';
import { barsOf, GLIDE_DOWN, liftIn, noBars, type Bars } from '../core/bar.ts';
import { dayBars, openBar, openHourText, passingT } from '../core/bars.ts';
import { dayLabel, nowT } from '../core/clock.ts';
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
import { S } from '../core/state.ts';
import { dayHours, dayOf, DAYS, firstHour, hourAtOffset, hourOf, lastHour, offsetOf } from '../core/time.ts';
import { slider, type Touch } from '../core/touch.ts';
import { trendOf, type Trend } from '../core/trend.ts';
import { groundOf, hillAt, hills, NUMBERS, signs, verdicts, type Tall } from '../paint/hills.ts';
import { weather } from '../paint/weather.ts';
import { useBeat, useWidth } from '../parts/hooks.ts';
import { markerArt, passingArt } from './art.ts';
import { PlayButton } from './PlayButton.tsx';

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
  readonly isBlank: boolean;
  readonly turn: Trend;
}
/** An arrow after the name of a day that got better or worse. */
const turnArt = (x: number, turn: Trend): string =>
  placed({ x, y: TOP - 12 }, path('day-turn', turn > 0 ? 'M-4.5 3.5h9L0 -3.5z' : 'M-4.5 -3.5h9L0 3.5z'));
function nameArt(x: number, day: number, isOpen: boolean, turn: Trend): string {
  const { short, number, isWeekend } = dayLabel(day);
  const text = `${short} ${number}`;
  const name = words('day-name', x + 2, TOP - 7, text, { size: 'sm', open: isOpen, weekend: isWeekend });
  return turn ? name + turnArt(x + 11 + widthOf(text, 'sm'), turn) : name;
}
/** The hours with a number beside the open one. */
const numbered = (hour: number): readonly number[] =>
  (hour < WIDE_HOUR ? FEW : MANY).filter(at => Math.abs(at - hourOf(S.t)) * hour > COVERED);
const numbersArt = (bars: Bars, x: number, hour: number): string =>
  numbered(hour)
    .flatMap(at => {
      const bar = bars[dayHours().indexOf(at)];
      if (!bar) return [];
      const look = { size: 'xs', anchor: 'middle', ...groundOf(bar) } as const;
      return words('hour-number', x + offsetOf(at) * hour, FLOOR - 4, String(at), look);
    })
    .join('');
/** Pales the part of today that is over. */
const goneArt = (x: number, wide: number, isOpen: boolean): string =>
  rect('gone', { x, y: TOP - 3, width: wide, height: FLOOR - TOP + 3 }, { on: isOpen ? 'card' : 'bar' }) +
  path('now-tip', `M${f(x + wide - 5)} ${TOP - 4}h10l-5 7z`);

function daysArt(days: readonly DayView[], w: number, first: number, open: number): string {
  const { day: dayW, hour, left } = measuresOf(w);
  const now = nowT();
  return days
    .map(({ bars, isBlank, turn }, i) => {
      const x = left(i);
      const day = first + i;
      const isOpen = day === open;
      const row = { x0: x, w: hour, floor: FLOOR, tall };
      const card = isOpen ? rect('day-card', { x: x - 3, y: -4, width: dayW + 6, height: HIGH + 8, round: 9 }) : '';
      const blank = { x, y: TOP + 1, width: dayW, height: 28 };
      const hours = isBlank
        ? (isOpen ? blankAt : hatch)(`week-${i}`, blank)
        : weather(bars, x, hour, TOP - 2, FLOOR) + hills(bars, row) + verdicts(bars, row, LINE);
      const over = offsetOf(clamp(hourOf(now), firstHour() - 0.5, lastHour() + 0.5)) * hour;
      /* reasons and hours only for the open day */
      const more = isOpen && !isBlank ? signs(bars, row, { foot: NUMBERS }) + numbersArt(bars, x, hour) : '';
      const gone = day === dayOf(now) ? goneArt(x, over, isOpen) : '';
      return card + nameArt(x, day, isOpen, turn) + hours + more + gone;
    })
    .join('');
}

/** The days, redrawn only when one of them changes. While the hour changes mostly the marker moves alone. */
function useDays(w: number, first: number, open: number): { readonly days: readonly DayView[]; readonly art: string } {
  const drawn = useRef<{ readonly from: readonly unknown[]; readonly art: string } | null>(null);
  const days = Array.from({ length: DAYS }, (_, i): DayView => {
    const reading = dayBars('main', first + i);
    return { bars: barsOf(reading), isBlank: reading.state === 'blank', turn: trendOf('main', first + i) };
  });
  const minutes = Math.floor(nowT() * 12);
  const numbers = numbered(measuresOf(w).hour).join();
  const from = [
    w,
    first,
    open,
    numbers,
    minutes,
    S.units,
    ...days.flatMap(({ bars, isBlank, turn }) => [bars, isBlank, turn])
  ];
  if (!drawn.current || from.some((one, i) => one !== drawn.current!.from[i]))
    drawn.current = { from, art: daysArt(days, w, first, open) };
  return { days, art: drawn.current.art };
}
export function WeekLine() {
  useBeat();
  const [ref, w] = useWidth<HTMLDivElement>(1180);
  const open = dayOf(S.t);
  const first = firstBarDay();
  const { days, art } = useDays(w, first, open);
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
        {...asSlider({
          label: 'Day and hour',
          now: (open - first) * 24 + hourOf(S.t),
          range: [firstHour(), (DAYS - 1) * 24 + lastHour()],
          text: openHourText(openBar('main', days[open - first]?.bars ?? noBars()))
        })}
        style={{ '--marker': f(x) }}
      >
        <Svg of={drawing('strip', { width: w, height: HIGH }, art + markers)} />
      </div>
    </div>
  );
}

function scrub({ x: share, arg }: Touch): void {
  const w = Number(arg);
  const { day, hour, left } = measuresOf(w);
  const x = share * w;
  const page = clamp(Math.floor((x + GAP / 2) / (day + GAP)), 0, DAYS - 1);
  scrubTo(firstBarDay() + page, hourAtOffset((x - left(page)) / hour));
}
/** The touch started on the names of the days: it picks a day and keeps the hour. */
let isOnNames = false;
const pull = (touch: Touch): void => (isOnNames ? pickDay(touch.x) : scrub(touch));
slider('weekline', {
  start(touch) {
    isOnNames = touch.y * HIGH < TOP - 3;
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
