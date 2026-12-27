/** The time bar: the hours of one day, and below them the days as tabs. Hours and days can be dragged. */
import { TAP_PX } from '@av/map';
import { clamp, f } from '@av/sky/math';
import { asSlider, drawing } from '@av/sky/svg';
import { Svg } from '@av/ui';
import { passingT } from '../core/bars.ts';
import { dayLabel, dayText } from '../core/clock.ts';
import { endScrub, firstBarDay, holdDays, moveHours, pickDay, startScrub, stopPlay } from '../core/clockwork.ts';
import { render } from '../core/frames.ts';
import { named, splitCommand } from '../core/run.ts';
import { frame } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayHours, dayOf, DAYS, firstHour, hourOf, lastHour, offsetOf } from '../core/time.ts';
import { explain, slider, type Touch } from '../core/touch.ts';
import { trendOf } from '../core/trend.ts';
import { useBeat, useWidth } from '../parts/hooks.ts';
import { passingArt } from './art.ts';
import { FLOOR, HIGH, NIGHT } from './measures.ts';
import { PlayButton } from './PlayButton.tsx';
import { Rail } from './rail.ts';
import { dayWords, openWords } from './words.ts';

/** The bar below the pane, and the one on the page of a shared forecast over it. */
const NAMES = ['main', 'shared'] as const;
type Name = (typeof NAMES)[number];
const rails: Readonly<Record<Name, Rail>> = { main: new Rail('main'), shared: new Rail('shared') };
const railOf = ({ arg }: Pick<Touch, 'arg'>): Rail => rails[named(NAMES, arg)];
/** The words of a position on a part of the bar, with its share of the width. */
const explainOn = (part: string, textAt: (rail: Rail, share: number) => string): void =>
  explain(part, (clientX, _, el) => {
    const { left, width } = el.getBoundingClientRect();
    return textAt(railOf({ arg: splitCommand(el.dataset['slide']!)[1] }), (clientX - left) / width);
  });
explainOn('bar', (rail, share) => rail.wordsAt(share));
explainOn('days', (_, share) => dayWords(firstBarDay() + Math.floor(clamp(share, 0, 0.999) * DAYS)));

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

slider('days', {
  start(touch) {
    stopPlay();
    holdDays(true);
    pickDay(touch.x);
  },
  move(touch) {
    pickDay(touch.x);
    if (Math.abs(touch.dx) > TAP_PX) railOf(touch).sayDay();
  },
  end(touch) {
    holdDays(false);
    railOf(touch).bubble = null;
    render();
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
  const turn = trendOf(day);
  return (
    <button
      role="tab"
      aria-selected={i === open}
      data-weekend={dayLabel(day).isWeekend ? '' : undefined}
      data-key-act={`day:${day}`}
      aria-label={dayWords(day)}
    >
      <Svg of={pages.tab(i)} />
      <b>
        {dayText(day)}
        {turn !== 0 && <i data-turn={turn > 0 ? 'up' : 'down'} />}
      </b>
    </button>
  );
}
function Days({ rail, name }: RailProps & { readonly name: Name }) {
  const { off, mark, tabW } = rail;
  const first = firstBarDay();
  const left = off * tabW;
  const dot = left + 3.5 + (offsetOf(mark) * (tabW - 7)) / dayHours().length;
  return (
    <div class="days" data-slide={`days:${name}`} data-explain="days" role="tablist" aria-label="Day">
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
export function TimeBar({ name = 'main' }: { readonly name?: Name }) {
  const [ref, w] = useWidth<HTMLDivElement>(frame.w);
  const rail = rails[name];
  useBeat();
  rail.update(w);
  const { bubble } = rail;
  return (
    <div class="timebar" ref={ref}>
      <PlayButton />
      <div
        class="hours"
        data-slide={`bar:${name}`}
        data-explain="bar"
        {...asSlider({
          label: 'Hour',
          now: hourOf(S.t),
          range: [firstHour(), lastHour()],
          text: openWords(rail.bar)
        })}
        style={{ '--w': `${f(rail.dayW)}px` }}
      >
        <HoursOfDays rail={rail} />
        <Passing rail={rail} />
        <span class="marker" style={{ '--x': `${f(rail.x - 30)}px` }}>
          <Svg of={drawing('', { width: 60, height: HIGH, view: [-30, 0, 60, HIGH] }, rail.marker())} />
        </span>
      </div>
      <Days rail={rail} name={name} />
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
