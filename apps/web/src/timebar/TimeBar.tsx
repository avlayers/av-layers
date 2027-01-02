/** The time bar: the hours of one day, and below them the days as tabs. Hours and days can be dragged. */
import { useMemo } from 'preact/hooks';
import { clamp, f } from '@av/air/math';
import { asSlider, drawingParts, type DrawingParts } from '@av/sky/svg';
import {
  dayHours,
  dayLabel,
  dayOf,
  DAYS,
  dayText,
  firstBarDay,
  firstHour,
  frame,
  hourOf,
  lastHour,
  offsetOf,
  passingT,
  S,
  trendOf
} from '@av/state/view';
import { Svg } from '@av/ui';
import { useBeat, useWidth } from '../parts/hooks.ts';
import { passingArt } from './art.ts';
import { rails, type Name } from './bartouch.ts';
import { FLOOR, HIGH, NIGHT } from './measures.ts';
import { PlayButton } from './PlayButton.tsx';
import type { Rail } from './rail.ts';
import { dayWords, openWords } from './words.ts';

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
            <Svg of={drawingParts('strip', { width: dayW, height: HIGH }, pages.hours(i))} />
          </div>
        ))}
      </div>
    </div>
  );
}
interface Tab {
  readonly day: number;
  readonly open: boolean;
  readonly art: DrawingParts | null;
}
function DayTab({ day, open, art }: Tab) {
  const turn = trendOf(day);
  const name = dayText(day);
  return (
    <button
      role="tab"
      aria-selected={open}
      tabIndex={open ? 0 : -1}
      data-weekend={dayLabel(day).isWeekend ? '' : undefined}
      data-key-act={`day:${day}`}
      aria-label={dayWords(day, turn, true)}
    >
      {useMemo(
        () => (
          <>
            {art && <Svg of={art} />}
            <b>
              {name}
              {turn !== 0 && <i data-turn={turn > 0 ? 'up' : 'down'} />}
            </b>
          </>
        ),
        [art, name, turn]
      )}
    </button>
  );
}
function Days({ rail, name }: RailProps & { readonly name: Name }) {
  const { off, mark, tabW } = rail;
  const first = firstBarDay();
  const left = off * tabW;
  const dot = left + 3.5 + (offsetOf(mark) * (tabW - 7)) / dayHours().length;
  return (
    <div class="days" data-scrub data-slide={`days:${name}`} data-explain="days" role="tablist" aria-label="Day">
      <i class="open" style={{ '--x': `${f(left)}px`, '--w': `${f(tabW)}px` }} />
      {PAGES.map(i => (
        <DayTab key={first + i} day={first + i} open={i === rail.open} art={rail.pages.tab(i)} />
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
      <Svg of={drawingParts('', { width: 60, height: HIGH, view: [-30, 0, 60, HIGH] }, passingArt(hourOf(t), FLOOR))} />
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
        data-scrub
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
        <span class="marker" style={{ '--x': `${f(rail.x - 30)}px` }}>
          <Svg of={drawingParts('', { width: 60, height: HIGH, view: [-30, 0, 60, HIGH] }, rail.marker())} />
        </span>
        <Passing rail={rail} />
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
