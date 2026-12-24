/** The bar of time on a big screen: room for all seven days in one line, so hours and days are the same drag. */
import { useRef } from 'preact/hooks';
import { clamp, f } from '@av/sky/math';
import { blankAt, hatch, Icon, Svg } from '@av/ui';
import { barsOf, hoursOf, turned } from '../core/bars.ts';
import { shownT, stopPlay, toward } from '../core/clockwork.ts';
import { render } from '../core/run.ts';
import { S } from '../core/state.ts';
import { DAYS, dayOf, FIRST_HOUR, heldToDay, hourOf, HOURS, LAST_HOUR } from '../core/time.ts';
import { dayLabel, nowT, U } from '../core/world.ts';
import { flats, hillAt, hills, signs, weather, wing, type Bars } from '../paint/hills.ts';
import { INK, SOFT, text, TIME } from '../paint/text.ts';
import { useBeat, useWidth } from './hooks.ts';
import { slider } from './sliders.ts';

const NIGHT = 20;
const TOP = 22;
const FLOOR = TOP + 50;
const H = FLOOR + 4;
const tall = (v: number): number => (v > 0.001 ? (v < 0.3 ? 12 : 15 + clamp((v - 0.3) / 0.7) * 30) : 0);
/** Left edge of a day, and the width of a day and of an hour. */
const measures = (w: number) => {
  const day = (w - NIGHT * (DAYS - 1)) / DAYS;
  return { day, hour: day / HOURS.length, left: (i: number) => i * (day + NIGHT) };
};
const first = (): number => Math.min(0, dayOf(S.t));

function art(
  days: readonly Bars[],
  blanks: readonly boolean[],
  w: number,
  from: number,
  open: number,
  now: number,
  turns: readonly number[]
): string {
  const { day, hour, left } = measures(w);
  const marked = hour < 8.5 ? [9, 15] : [6, 9, 12, 15, 18];
  return days
    .map((bars, i) => {
      const x0 = left(i);
      const on = from + i === open;
      const { short, number } = dayLabel(from + i);
      const weekend = short.startsWith('S');
      const turn = turns[i]!;
      let out = i
        ? `<rect x="${f(x0 - NIGHT)}" width="${NIGHT}" height="${H}" fill="${INK}" fill-opacity=".09"/><circle cx="${f(x0 - NIGHT / 2)}" cy="${TOP - 9}" r="2.600" fill="${INK}" fill-opacity=".4"/>`
        : '';
      if (on)
        out += `<rect x="${f(x0 - 3)}" y="-4" width="${f(day + 6)}" height="${H + 8}" rx="9" fill="var(--wm-paper)"/>`;
      out += text(x0 + 2, TOP - 7, `${short} ${number}`, {
        size: 13.5,
        weight: on ? 800 : weekend ? 740 : 600,
        color: on || weekend ? INK : SOFT
      });
      if (turn)
        out += `<path transform="translate(${f(x0 + 11 + `${short} ${number}`.length * 7.4)} ${TOP - 12})" d="${turn > 0 ? 'M-4.500 3.500h9L0 -3.500z' : 'M-4.500 -3.500h9L0 3.500z'}" fill="${INK}"/>`;
      out += blanks[i]
        ? (on ? blankAt : hatch)(`week-${i}`, x0, TOP + 1, day, 28)
        : weather(bars, x0, hour, TOP - 2, FLOOR, false) +
          flats(bars, x0, hour, FLOOR - 0.5, 3) +
          hills(bars, x0, hour, FLOOR + 1, tall) +
          signs(bars, x0, hour, FLOOR, tall);
      for (const h of marked) {
        const bar = bars[h - FIRST_HOUR]!;
        const up = bar.height > 0.001;
        out += text(x0 + (h - FIRST_HOUR + 0.5) * hour, FLOOR - 4, String(h), {
          size: 12,
          weight: 700,
          align: 'middle',
          color: up && bar.verdict === 'ok' && !bar.soft ? '#fff' : up ? INK : SOFT
        });
      }
      if (from + i === dayOf(now)) {
        const x = x0 + (clamp(hourOf(now), FIRST_HOUR - 0.5, LAST_HOUR + 0.5) - FIRST_HOUR + 0.5) * hour;
        out += `<rect x="${f(x0)}" y="${TOP - 3}" width="${f(x - x0)}" height="${FLOOR - TOP + 3}" fill="${on ? 'var(--wm-paper)' : 'var(--wm-tile)'}" fill-opacity=".62"/><path d="M${f(x - 5)} ${TOP - 4}h10l-5 7z" fill="${TIME}"/>`;
      }
      return out;
    })
    .join('');
}
function marker(bars: Bars): string {
  const t = shownT();
  const high = hillAt(bars, hourOf(t) - FIRST_HOUR + 0.5, tall);
  const fly = high > 9;
  const y = fly ? FLOOR - high - 7 : FLOOR - 28;
  const hour = hourOf(S.t);
  const words = hour % 1 ? U().clock(hour) : String(hour);
  const wide = words.length > 2 ? 46 : 28;
  return (
    `<path d="M0 ${f(y + 5)}V${FLOOR - 14}" stroke="#fff" stroke-width="5"/><path d="M0 ${f(y + 5)}V${FLOOR - 14}" stroke="${TIME}" stroke-width="2.600"/><rect x="${-wide / 2}" y="${FLOOR - 17}" width="${wide}" height="19" rx="6.500" fill="${TIME}" stroke="#fff" stroke-width="1.800"/>${text(0, FLOOR - 2.6, words, { size: 14.5, weight: 800, color: 'var(--wm-on-time)', align: 'middle' })}` +
    (fly
      ? `<g transform="translate(0 ${f(y)})">${wing(1.05)}</g>`
      : `<circle cy="${f(y)}" r="4.500" fill="${TIME}" stroke="#fff" stroke-width="2"/>`)
  );
}
export function WeekLine() {
  useBeat();
  const [ref, w] = useWidth<HTMLDivElement>(1180);
  const from = first();
  const open = dayOf(S.t);
  const now = nowT();
  const answers = Array.from({ length: DAYS }, (_, i) => hoursOf('main', from + i));
  const days = answers.map(barsOf);
  const blanks = answers.map(({ state }) => state === 'blank');
  const turns = days.map((_, i) => turned('main', from + i));
  /* only the marker moves with the hour; the days are drawn again when one of them changed */
  const drawn = useRef<{ readonly of: readonly unknown[]; readonly still: string } | null>(null);
  const of = [w, from, open, Math.floor(now * 12), turns.join(), blanks.join(), S.units, ...days];
  if (!drawn.current || of.some((one, i) => one !== drawn.current!.of[i]))
    drawn.current = { of, still: art(days, blanks, w, from, open, now, turns) };
  const { still } = drawn.current;
  const { hour, left } = measures(w);
  const t = shownT();
  const i = clamp(dayOf(t) - from, 0, DAYS - 1);
  const x = left(i) + (hourOf(t) - FIRST_HOUR + 0.5) * hour;
  const day = dayLabel(open);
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
        aria-valuetext={`${day.long} ${day.number}, ${U().clock(hourOf(S.t))}`}
      >
        <Svg
          of={`<svg width="${w}" height="${H}" viewBox="0 0 ${w} ${H}" aria-hidden="true">${still}<g transform="translate(${f(x)} 0)">${marker(days[i]!)}</g></svg>`}
        />
      </div>
    </div>
  );
}
function read(share: number, w: number): void {
  const { day, hour, left } = measures(w);
  const x = share * w;
  const i = clamp(Math.floor((x + NIGHT / 2) / (day + NIGHT)), 0, DAYS - 1);
  const h = heldToDay((x - left(i)) / hour + FIRST_HOUR - 0.5);
  const steps = S.pane === 'route' ? 4 : 1;
  const start = (first() + i) * 24;
  const t = start + Math.round(h * steps) / steps;
  toward(start + h);
  if (t !== S.t) {
    S.t = t;
    render();
  }
}
slider('weekline', {
  start({ x, arg }) {
    stopPlay();
    S.scrub = true;
    read(x, Number(arg));
  },
  move({ x, arg }) {
    read(x, Number(arg));
  },
  end() {
    S.scrub = false;
    toward(S.t);
    render();
  }
});
