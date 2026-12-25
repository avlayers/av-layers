/**
 * The bar of time. Top: one day by the hour. Below it: every day, hanging like sheet tabs. Both draw the same hills, so "which day" and
 * "what hour" are one look. Drag the hours, drag the days, or press play.
 */
import { clamp, f } from '@av/sky/math';
import { Icon, Svg } from '@av/ui';
import { sayBar, sayDay } from '../core/bar.ts';
import type { Hours } from '../core/bars.ts';
import { firstOnBar, holdDays, hoursOn, setDay, stopPlay, toward } from '../core/clockwork.ts';
import { render } from '../core/frames.ts';
import { act } from '../core/run.ts';
import { frame } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayOf, DAYS, FIRST_HOUR, hourOf, LAST_HOUR } from '../core/time.ts';
import { slider, type Touch } from '../core/touch.ts';
import { turned } from '../core/turned.ts';
import { dayLabel, U } from '../core/world.ts';
import { useBeat, useWidth } from '../parts/hooks.ts';
import { COUNT, HIGH, NIGHT, placeOf } from './measures.ts';
import { Rail } from './rail.ts';

/** The bar under the pane and the one on a page of its own each keep their place. */
const rails: Readonly<Record<Hours, Rail>> = { main: new Rail('main'), launch: new Rail('launch') };
const railOf = ({ arg }: Touch): Rail => rails[arg as Hours];

slider('bar', {
  sideways: true,
  start(touch) {
    stopPlay();
    S.scrub = true;
    railOf(touch).pull(touch);
  },
  move: touch => railOf(touch).pull(touch),
  end(touch) {
    railOf(touch).drop();
    S.scrub = false;
    toward(S.t);
    render();
  },
  step: hoursOn
});

/** The open day when a finger came down on the days. */
let before = 0;
function pickDay({ x }: Touch): void {
  const day = firstOnBar() + Math.floor(clamp(x, 0, 0.999) * DAYS);
  if (day === dayOf(S.t)) return;
  setDay(day);
  render();
}
slider('days', {
  start(touch) {
    stopPlay();
    before = dayOf(S.t);
    holdDays(true);
    pickDay(touch);
  },
  move(touch) {
    pickDay(touch);
    if (Math.abs(touch.dx) > 7) railOf(touch).sayDay();
  },
  end(touch, isTap) {
    holdDays(false);
    railOf(touch).bubble = null;
    /* the open day, tapped again, zooms out to all of them */
    if (isTap && before === dayOf(S.t)) act('week');
    else render();
  }
});

/** Pages: the days by number, from the first on the bar. */
const PAGES = Array.from({ length: DAYS }, (_, i) => i);
/** Signs this near the wing fade, so it never flies through one; the reason of its own hour stands in the head of the pane anyway, px. */
const CLEAR = 18;
const SIGN = /<g data-sign="([-\d.]+)">/g;
const withoutSignsAt = (art: string, x: number): string =>
  art.replace(SIGN, (tag, at: string) => (Math.abs(Number(at) - x) < CLEAR ? '<g opacity="0">' : tag));

interface RailProps {
  readonly rail: Rail;
}
function HoursOfDays({ rail }: RailProps) {
  const { dayW, open, pages } = rail;
  const first = firstOnBar();
  const step = dayW + NIGHT;
  const drawing = (i: number): string => {
    const art = i === open ? withoutSignsAt(pages.hours(i), rail.x) : pages.hours(i);
    return `<svg viewBox="0 0 ${f(dayW)} ${HIGH}" width="${f(dayW)}" height="${HIGH}" aria-hidden="true">${art}</svg>`;
  };
  return (
    <div class="pages">
      <div style={{ '--x': `${f(-rail.off * step)}px` }}>
        {PAGES.filter(i => Math.abs(i - rail.off) < 1.2).map(i => (
          <div key={first + i} class="day" style={{ '--x': `${f(i * step)}px` }}>
            {i > 0 && <i class="night" />}
            <Svg of={drawing(i)} />
          </div>
        ))}
      </div>
    </div>
  );
}
function DayTab({ rail, hours, i }: RailProps & { readonly hours: Hours; readonly i: number }) {
  const { open, pages } = rail;
  const day = firstOnBar() + i;
  const { short, long, number } = dayLabel(day);
  const turn = turned(hours, day);
  const change = turn && (turn > 0 ? '. Better than in the forecast before' : '. Worse than in the forecast before');
  return (
    <button
      role="tab"
      aria-selected={i === open}
      data-weekend={short.startsWith('S') ? '' : undefined}
      data-key-act={i === open ? 'week' : `day:${day}`}
      aria-label={`${long} ${number}: ${sayDay(pages.bars(i))}${change || ''}`}
    >
      <Svg of={pages.tab(i)} />
      <b>
        {short} {number}
        {turn !== 0 && <i data-turn={turn > 0 ? 'up' : 'down'} />}
      </b>
    </button>
  );
}
function Days({ rail, hours }: RailProps & { readonly hours: Hours }) {
  const { off, mark, tabW } = rail;
  const first = firstOnBar();
  const left = off * tabW;
  const dot = left + 3.5 + (placeOf(mark) * (tabW - 7)) / COUNT;
  return (
    <div class="days" data-slide={`days:${hours}`} role="tablist" aria-label="Day">
      <i class="open" style={{ '--x': `${f(left)}px`, '--w': `${f(tabW)}px` }} />
      {PAGES.map(i => (
        <DayTab key={first + i} rail={rail} hours={hours} i={i} />
      ))}
      <i class="dot" style={{ '--x': `${f(dot)}px` }} />
    </div>
  );
}
export function TimeBar({ hours = 'main' }: { readonly hours?: Hours }) {
  const [ref, w] = useWidth<HTMLDivElement>(frame.w);
  const rail = rails[hours];
  useBeat();
  rail.update(w);
  const { bubble } = rail;
  return (
    <div class="timebar" ref={ref}>
      <button class="play" data-act="play" aria-label={S.play ? 'Stop' : 'Play the day'}>
        <Icon id={S.play ? 'pause' : 'play'} size={22} weight={2.2} fill={S.play ? 'none' : 'currentColor'} />
      </button>
      <div
        class="hours"
        data-slide={`bar:${hours}`}
        role="slider"
        tabIndex={0}
        aria-label="Hour"
        aria-valuemin={FIRST_HOUR}
        aria-valuemax={LAST_HOUR}
        aria-valuenow={hourOf(S.t)}
        aria-valuetext={`${dayLabel(dayOf(S.t)).long} ${U().clock(S.t)}, ${sayBar(rail.bar)}`}
        style={{ '--w': `${f(rail.dayW)}px` }}
      >
        <HoursOfDays rail={rail} />
        <span class="marker" style={{ '--x': `${f(rail.x - 30)}px` }}>
          <Svg of={rail.marker()} />
        </span>
      </div>
      <Days rail={rail} hours={hours} />
      {bubble && (
        <div class="bubble" aria-hidden="true" style={{ '--x': `${f(clamp(bubble.x, 64, w - 64))}px` }}>
          <b>{bubble.words}</b>
          {bubble.mark && <Svg of={bubble.mark} />}
        </div>
      )}
    </div>
  );
}
