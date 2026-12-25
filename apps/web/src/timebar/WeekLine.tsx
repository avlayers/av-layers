/** The bar of time on a big screen: room for all seven days in one line, so hours and days are the same drag. */
import { useRef } from 'preact/hooks';
import { clamp, f } from '@av/sky/math';
import { blankAt, hatch, Icon, Svg } from '@av/ui';
import { barsOf, GLIDE_DOWN, liftIn, type Bars } from '../core/bar.ts';
import { hoursOf } from '../core/bars.ts';
import { hoursOn, shownT, stopPlay, toward } from '../core/clockwork.ts';
import { render } from '../core/run.ts';
import { S } from '../core/state.ts';
import { dayOf, DAYS, FIRST_HOUR, firstDay, heldToDay, hourOf, HOURS, LAST_HOUR } from '../core/time.ts';
import { slider } from '../core/touch.ts';
import { turned, type Turn } from '../core/turned.ts';
import { dayLabel, nowT, U } from '../core/world.ts';
import { flats, hillAt, hills, inkOn, signs, type Tall } from '../paint/hills.ts';
import { INK, PAPER, SOFT, text, TIME } from '../paint/text.ts';
import { weather } from '../paint/weather.ts';
import { useBeat, useWidth } from '../parts/hooks.ts';
import { bigMarkerArt } from './art.ts';
import { placeOf } from './measures.ts';

const NIGHT = 20;
const TOP = 22;
const FLOOR = TOP + 50;
const HIGH = FLOOR + 4;
/** Hours that get a number, on narrow and on wide days, and the width of an hour between the two, px. */
const FEW = [9, 15];
const MANY = [6, 9, 12, 15, 18];
const WIDE_HOUR = 8.5;
const tall: Tall = height => (height < GLIDE_DOWN ? 12 : 15 + liftIn(height) * 30);

/** The width of a day and of an hour, and the left edge of a day. */
const measuresOf = (w: number) => {
  const day = (w - NIGHT * (DAYS - 1)) / DAYS;
  return { day, hour: day / HOURS.length, left: (page: number) => page * (day + NIGHT) };
};

interface DayView {
  readonly bars: Bars;
  readonly isBlank: boolean;
  readonly turn: Turn;
}
const nightArt = (x: number): string =>
  `<rect x="${f(x - NIGHT)}" width="${NIGHT}" height="${HIGH}" fill="${INK}" fill-opacity=".09"/><circle cx="${f(x - NIGHT / 2)}" cy="${TOP - 9}" r="2.600" fill="${INK}" fill-opacity=".4"/>`;
/** A small arrow behind the name of a day that got better or worse. */
const turnArt = (x: number, turn: Turn): string =>
  `<path transform="translate(${f(x)} ${TOP - 12})" d="${turn > 0 ? 'M-4.500 3.500h9L0 -3.500z' : 'M-4.500 -3.500h9L0 3.500z'}" fill="${INK}"/>`;
function nameArt(x: number, day: number, isOpen: boolean, turn: Turn): string {
  const { short, number } = dayLabel(day);
  const words = `${short} ${number}`;
  const isWeekend = short.startsWith('S');
  const plain = isWeekend ? 740 : 600;
  return (
    text(x + 2, TOP - 7, words, {
      size: 13.5,
      weight: isOpen ? 800 : plain,
      color: isOpen || isWeekend ? INK : SOFT
    }) + (turn ? turnArt(x + 11 + words.length * 7.4, turn) : '')
  );
}
const numbersArt = (bars: Bars, x: number, hour: number): string =>
  (hour < WIDE_HOUR ? FEW : MANY)
    .map(at =>
      text(x + placeOf(at) * hour, FLOOR - 4, String(at), {
        size: 12,
        weight: 700,
        align: 'middle',
        color: inkOn(bars[at - FIRST_HOUR]!)
      })
    )
    .join('');
/** The part of today that is over is paler. */
const goneArt = (x: number, wide: number, ground: string): string =>
  `<rect x="${f(x)}" y="${TOP - 3}" width="${f(wide)}" height="${FLOOR - TOP + 3}" fill="${ground}" fill-opacity=".62"/><path d="M${f(x + wide - 5)} ${TOP - 4}h10l-5 7z" fill="${TIME}"/>`;

function daysArt(days: readonly DayView[], w: number, first: number, open: number): string {
  const { day: dayW, hour, left } = measuresOf(w);
  const now = nowT();
  return days
    .map(({ bars, isBlank, turn }, i) => {
      const x = left(i);
      const day = first + i;
      const isOpen = day === open;
      const row = { x0: x, w: hour, floor: FLOOR, tall };
      const card = `<rect x="${f(x - 3)}" y="-4" width="${f(dayW + 6)}" height="${HIGH + 8}" rx="9" fill="${PAPER}"/>`;
      const hours = isBlank
        ? (isOpen ? blankAt : hatch)(`week-${i}`, x, TOP + 1, dayW, 28)
        : weather(bars, x, hour, TOP - 2, FLOOR, false) +
          flats(bars, { ...row, floor: FLOOR - 0.5 }, 3) +
          hills(bars, { ...row, floor: FLOOR + 1 }) +
          signs(bars, row);
      const isToday = day === dayOf(now);
      const over = placeOf(clamp(hourOf(now), FIRST_HOUR - 0.5, LAST_HOUR + 0.5)) * hour;
      return (
        (i ? nightArt(x) : '') +
        (isOpen ? card : '') +
        nameArt(x, day, isOpen, turn) +
        hours +
        numbersArt(bars, x, hour) +
        (isToday ? goneArt(x, over, isOpen ? PAPER : 'var(--wm-tile)') : '')
      );
    })
    .join('');
}

/** The days, drawn again only when one of them changed: with the hour only the marker moves. */
function useDays(w: number, first: number, open: number): { readonly days: readonly DayView[]; readonly art: string } {
  const drawn = useRef<{ readonly from: readonly unknown[]; readonly art: string } | null>(null);
  const days = Array.from({ length: DAYS }, (_, i): DayView => {
    const answer = hoursOf('main', first + i);
    return { bars: barsOf(answer), isBlank: answer.state === 'blank', turn: turned('main', first + i) };
  });
  const minutes = Math.floor(nowT() * 12);
  const from = [w, first, open, minutes, S.units, ...days.flatMap(({ bars, isBlank, turn }) => [bars, isBlank, turn])];
  if (!drawn.current || from.some((one, i) => one !== drawn.current!.from[i]))
    drawn.current = { from, art: daysArt(days, w, first, open) };
  return { days, art: drawn.current.art };
}
export function WeekLine() {
  useBeat();
  const [ref, w] = useWidth<HTMLDivElement>(1180);
  const open = dayOf(S.t);
  const first = firstDay(open);
  const { days, art } = useDays(w, first, open);
  const { hour, left } = measuresOf(w);
  const t = shownT();
  const page = clamp(dayOf(t) - first, 0, DAYS - 1);
  const place = placeOf(hourOf(t));
  const marker = bigMarkerArt(hourOf(S.t), hillAt(days[page]!.bars, place, tall), FLOOR);
  const { long, number } = dayLabel(open);
  return (
    <div class="weekline">
      <button class="play" data-act="play" aria-label={S.play ? 'Stop' : 'Play the days'}>
        <Icon id={S.play ? 'pause' : 'play'} size={24} fill="currentColor" />
      </button>
      <div
        class="weekline-days"
        ref={ref}
        data-slide={`weekline:${w}`}
        role="slider"
        tabIndex={0}
        aria-label="Day and hour"
        aria-valuenow={Math.round(hourOf(S.t))}
        aria-valuetext={`${long} ${number}, ${U().clock(hourOf(S.t))}`}
      >
        <Svg
          of={`<svg width="${w}" height="${HIGH}" viewBox="0 0 ${w} ${HIGH}" aria-hidden="true">${art}<g transform="translate(${f(left(page) + place * hour)} 0)">${marker}</g></svg>`}
        />
      </div>
    </div>
  );
}

/** The day and hour under a finger, `share` of the way along the line. */
function read(share: number, w: number): void {
  const { day, hour, left } = measuresOf(w);
  const x = share * w;
  const page = clamp(Math.floor((x + NIGHT / 2) / (day + NIGHT)), 0, DAYS - 1);
  const at = heldToDay((x - left(page)) / hour + FIRST_HOUR - 0.5);
  const midnight = (firstDay(dayOf(S.t)) + page) * 24;
  /* a route starts at any quarter of an hour */
  const steps = S.pane === 'route' ? 4 : 1;
  const t = midnight + Math.round(at * steps) / steps;
  toward(midnight + at);
  if (t === S.t) return;
  S.t = t;
  render();
}
slider('weekline', {
  start({ x, arg }) {
    stopPlay();
    S.scrub = true;
    read(x, Number(arg));
  },
  move: ({ x, arg }) => read(x, Number(arg)),
  end() {
    S.scrub = false;
    toward(S.t);
    render();
  },
  step: hoursOn
});
