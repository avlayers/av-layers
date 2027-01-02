/** The time bar of a wide screen: all seven days in one row. */
import { useRef } from 'preact/hooks';
import { clamp, f } from '@av/air/math';
import { asSlider, drawingParts, path, placed, rect, widthOf, words, type DrawingParts } from '@av/sky/svg';
import {
  barsOf,
  clockNow,
  dayBars,
  dayHours,
  dayLabel,
  dayOf,
  DAYS,
  dayText,
  firstBarDay,
  firstHour,
  GLIDE_DOWN,
  hourOf,
  lastHour,
  liftIn,
  noBars,
  nowT,
  offsetOf,
  openBar,
  passingT,
  S,
  shownT,
  trendOf,
  whyMissing,
  type Bars,
  type Lack,
  type Trend
} from '@av/state/view';
import type { IconName } from '@av/tokens/icons';
import { blankAt, hatch, Svg } from '@av/ui';
import { hillAt, hills, hourNumbers, NUMBERS, signs, verdicts, type Tall } from '../paint/hills.ts';
import { weather } from '../paint/weather.ts';
import { useBeat, useWidth } from '../parts/hooks.ts';
import { goneArt, markerArt, nowStep, passingArt } from './art.ts';
import { same } from './pages.ts';
import { PlayButton } from './PlayButton.tsx';
import { FLOOR, HIGH, measuresOf, TOP } from './weekmeasures.ts';
import './weektouch.ts';
import { openWords } from './words.ts';

/** The middle of the verdict line below the ground line. */
const LINE = 2;
/** Hours with a number, on narrow and on wide days, and the width of an hour between the two, px. */
const FEW = [9, 15];
const MANY = [6, 9, 12, 15, 18, 21];
const WIDE_HOUR = 8.5;
/** The number of the open hour covers the others up to this distance, px. */
const COVERED = 21;
const tall: Tall = height => (height < GLIDE_DOWN ? 12 : 15 + liftIn(height) * 30);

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

function dayArt({ bars, why, turn }: DayView, i: number, w: number, day: number, isOpen: boolean): string {
  const { day: dayW, hour, left } = measuresOf(w);
  const now = nowT();
  const x = left(i);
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
}

interface Painted extends DayView {
  /** Only the selected day has numbers, including an empty string if none fit. */
  readonly numbers: string | null;
  readonly art: string;
}
interface CachedWeek {
  readonly w: number;
  readonly first: number;
  readonly now: number;
  readonly date: string;
  readonly hours: readonly number[];
  readonly days: readonly Painted[];
  readonly art: DrawingParts;
}

/** Read every day on every draw so the feed keeps it live. Repaint only the days whose visible inputs changed. */
function useDays(w: number, first: number, open: number) {
  const cache = useRef<CachedWeek | null>(null);
  const now = nowStep();
  const date = clockNow().date(first);
  const hours = dayHours();
  const old = cache.current;
  const held =
    old?.w === w && old.first === first && old.date === date && old.hours === hours && old.now === now ? old : null;
  const numbers = numbered(measuresOf(w).hour).join();
  const days = Array.from({ length: DAYS }, (_, i): Painted => {
    const day = first + i;
    const reading = dayBars(day);
    const view = { bars: barsOf(reading), why: whyMissing(reading), turn: trendOf(day) };
    const labels = day === open ? numbers : null;
    const last = held?.days[i];
    const reuse =
      last &&
      last.numbers === labels &&
      last.turn === view.turn &&
      last.why?.icon === view.why?.icon &&
      same(last.bars, view.bars);
    return reuse ? last : { ...view, numbers: labels, art: dayArt(view, i, w, day, day === open) };
  });
  const art =
    held && days.every((d, i) => d === held.days[i])
      ? held.art
      : drawingParts('strip', { width: w, height: HIGH }, days.map(day => day.art).join(''));
  cache.current = { w, first, now, date, hours, days, art };
  return { days, art };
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
    placed({ x }, markerArt(hourOf(S.t), { hill, floor: FLOOR })) +
    (passing === null ? '' : placed({ x: xAt(passing) }, passingArt(hourOf(passing), FLOOR)));
  return (
    <div class="weekline">
      <PlayButton size="lg" />
      <div
        class="weekline-days"
        data-scrub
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
        <Svg of={drawingParts('wing-over', { width: w, height: HIGH }, markers)} />
      </div>
    </div>
  );
}
