/** The time bar: the hours of one day, and below them the days as tabs. Hours and days can be dragged. */
import { TAP_PX } from '@av/map';
import { clamp, f } from '@av/sky/math';
import { asSlider, drawing } from '@av/sky/svg';
import { Svg } from '@av/ui';
import { dayVerdictText } from '../core/bar.ts';
import { BAR_IDS, openHourText, passingT, type BarId } from '../core/bars.ts';
import { dayLabel } from '../core/clock.ts';
import { endScrub, firstBarDay, holdDays, moveHours, pickDay, startScrub, stopPlay } from '../core/clockwork.ts';
import { render } from '../core/frames.ts';
import { act, named } from '../core/run.ts';
import { frame } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayHours, dayOf, DAYS, firstHour, hourOf, lastHour, offsetOf } from '../core/time.ts';
import { slider, type Touch } from '../core/touch.ts';
import { trendOf } from '../core/trend.ts';
import { useBeat, useWidth } from '../parts/hooks.ts';
import { passingArt } from './art.ts';
import { FLOOR, HIGH, NIGHT } from './measures.ts';
import { PlayButton } from './PlayButton.tsx';
import { Rail } from './rail.ts';

/** The bar below the pane, and the one on a page over the map. */
const rails: Readonly<Record<BarId, Rail>> = { main: new Rail('main'), launch: new Rail('launch') };
const railOf = ({ arg }: Touch): Rail => rails[named(BAR_IDS, arg)];

slider('bar', {
  sideways: true,
  start(touch) {
    startScrub();
    railOf(touch).pull(touch);
  },
  move: touch => railOf(touch).pull(touch),
  end(touch) {
    railOf(touch).drop();
    endScrub();
  },
  step: moveHours
});

/** The open day at touch down. */
let before = 0;
slider('days', {
  start(touch) {
    stopPlay();
    before = dayOf(S.t);
    holdDays(true);
    pickDay(touch.x);
  },
  move(touch) {
    pickDay(touch.x);
    if (Math.abs(touch.dx) > TAP_PX) railOf(touch).sayDay();
  },
  end(touch, isTap) {
    holdDays(false);
    railOf(touch).bubble = null;
    /* a tap on the open day shows the week */
    if (isTap && before === dayOf(S.t)) act('week');
    else render();
  }
});

const PAGES = Array.from({ length: DAYS }, (_, i) => i);
/** Half the width of a wide bubble, px. */
const BUBBLE = 116;

interface RailProps {
  readonly rail: Rail;
}
function HoursOfDays({ rail }: RailProps) {
  const { dayW, open, pages } = rail;
  const first = firstBarDay();
  const step = dayW + NIGHT;
  return (
    <div class="pages">
      <div style={{ '--x': `${f(-rail.off * step)}px`, '--night': `${NIGHT}px` }}>
        {PAGES.filter(i => Math.abs(i - rail.off) < 1.2).map(i => (
          <div
            key={first + i}
            class="day"
            style={{ '--x': `${f(i * step)}px`, '--marker': i === open ? f(rail.x) : undefined }}
          >
            {i > 0 && <i class="gap" />}
            <Svg of={drawing('strip', { width: dayW, height: HIGH }, pages.hours(i))} />
          </div>
        ))}
      </div>
    </div>
  );
}
function DayTab({ rail, i }: RailProps & { readonly i: number }) {
  const { open, pages } = rail;
  const day = firstBarDay() + i;
  const { short, long, number, isWeekend } = dayLabel(day);
  const turn = trendOf(rail.id, day);
  const change = turn && (turn > 0 ? '. Better than in the last run' : '. Worse than in the last run');
  return (
    <button
      role="tab"
      aria-selected={i === open}
      data-weekend={isWeekend ? '' : undefined}
      data-key-act={i === open ? 'week' : `day:${day}`}
      aria-label={`${long} ${number}: ${dayVerdictText(pages.bars(i))}${change || ''}`}
    >
      <Svg of={pages.tab(i)} />
      <b>
        {short} {number}
        {turn !== 0 && <i data-turn={turn > 0 ? 'up' : 'down'} />}
      </b>
    </button>
  );
}
function Days({ rail }: RailProps) {
  const { id, off, mark, tabW } = rail;
  const first = firstBarDay();
  const left = off * tabW;
  const dot = left + 3.5 + (offsetOf(mark) * (tabW - 7)) / dayHours().length;
  return (
    <div class="days" data-slide={`days:${id}`} role="tablist" aria-label="Day">
      <i class="open" style={{ '--x': `${f(left)}px`, '--w': `${f(tabW)}px` }} />
      {PAGES.map(i => (
        <DayTab key={first + i} rail={rail} i={i} />
      ))}
      <i class="dot" style={{ '--x': `${f(dot)}px` }} />
    </div>
  );
}
/** The wing on a route at its own time. */
function Passing({ rail }: RailProps) {
  const t = passingT();
  if (t === null || dayOf(t) !== dayOf(S.t)) return null;
  return (
    <span class="marker" style={{ '--x': `${f(rail.xAt(hourOf(t)) - 30)}px` }}>
      <Svg of={drawing('', { width: 60, height: HIGH, view: [-30, 0, 60, HIGH] }, passingArt(FLOOR))} />
    </span>
  );
}
export function TimeBar({ bar = 'main' }: { readonly bar?: BarId }) {
  const [ref, w] = useWidth<HTMLDivElement>(frame.w);
  const rail = rails[bar];
  useBeat();
  rail.update(w);
  const { bubble } = rail;
  return (
    <div class="timebar" ref={ref}>
      <PlayButton />
      <div
        class="hours"
        data-slide={`bar:${bar}`}
        {...asSlider({
          label: 'Hour',
          now: hourOf(S.t),
          range: [firstHour(), lastHour()],
          text: openHourText(rail.bar)
        })}
        style={{ '--w': `${f(rail.dayW)}px` }}
      >
        <HoursOfDays rail={rail} />
        <Passing rail={rail} />
        <span class="marker" style={{ '--x': `${f(rail.x - 30)}px` }}>
          <Svg of={drawing('', { width: 60, height: HIGH, view: [-30, 0, 60, HIGH] }, rail.marker())} />
        </span>
      </div>
      <Days rail={rail} />
      {bubble && (
        <div class="bubble" aria-hidden="true" style={{ '--x': `${f(clamp(bubble.x, BUBBLE, w - BUBBLE))}px` }}>
          <span>{bubble.name}</span>
          <b>{bubble.words}</b>
          {bubble.mark && <Svg of={bubble.mark} />}
        </div>
      )}
    </div>
  );
}
