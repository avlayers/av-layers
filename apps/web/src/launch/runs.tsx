/** Did the forecast for this day keep changing? The runs before the newest, laid beside it. */
import { ready, unserved, valueOf, type Run } from '@av/feed';
import type { Spot } from '@av/pilot';
import { f } from '@av/sky/math';
import { blankAt, Icon, Svg } from '@av/ui';
import { launchBars } from '../core/bars.ts';
import { S } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { feed, look, U } from '../core/world.ts';
import { BAR_STRONG, chart, EDGE, GUTTER, sign } from '../paint/chart.ts';
import { INK, PAPER, SOFT, text } from '../paint/text.ts';
import { HourRow } from '../parts/HourRow.tsx';

/** Runs back from the newest. */
const BACK = [0, 1, 2, 3, 4] as const;
const HOUR_MS = 3_600_000;
interface Told {
  readonly before: number;
  readonly run: Run | null;
  /** Hours older than the newest one. */
  readonly age: number | null;
  /** Wind above launch at the hour on the screen, m/s. */
  readonly aloft: number | null;
}
function runsOf(spot: Spot, day: number): readonly Told[] {
  const runs = BACK.map(before => {
    const week = valueOf(feed().week(spot, { model: S.model, before }));
    return week?.run(day) ?? null;
  });
  const newest = runs[0]?.cycle ?? null;
  return runs.map((run, before) => ({
    before,
    run,
    age: run && newest !== null ? Math.round((newest - run.cycle) / HOUR_MS) : null,
    aloft: run ? (look(spot, S.t, { model: S.model, before }).facts?.aloft?.speed ?? null) : null
  }));
}

const HIGH = 86;
/** Height above launch of that wind, m, and the least the chart shows, m/s. */
const ALOFT_M = 750;
const LEAST_MOST = 11;
/** The oldest run stands at the left, and at least this many hours fit, h. */
const LEAST_AGE = 12;
function windChart(w: number, told: readonly Told[]): string {
  const format = U();
  const points = told.flatMap(({ age, aloft }) => (age === null || aloft === null ? [] : [{ age, aloft }]));
  const most = Math.max(LEAST_MOST, ...points.map(({ aloft }) => aloft)) * 1.15;
  const oldest = Math.max(LEAST_AGE, ...points.map(({ age }) => age));
  const x = (age: number): number => w - EDGE - 26 - (age / oldest) * (w - GUTTER - EDGE - 60);
  const y = (speed: number): number => HIGH - 22 - (speed / most) * (HIGH - 40);
  const line = points.map(({ age, aloft }) => `${f(x(age))} ${f(y(aloft))}`).join('L');
  const dot = ({ age, aloft }: (typeof points)[number]): string =>
    `<circle cx="${f(x(age))}" cy="${f(y(aloft))}" r="${age ? 4 : 6}" fill="${age ? PAPER : INK}" stroke="${INK}" stroke-width="2.200"/>` +
    text(x(age), y(aloft) - 10, format.wind(aloft), { align: 'middle', size: 14, weight: 760, color: INK }) +
    text(x(age), HIGH - 5, age ? `−${age}` : '0', { align: 'middle', color: SOFT });
  const draw = (): string =>
    sign('wind', 0, HIGH - 6, `Wind ${format.rise(ALOFT_M)} above launch, in each run`) +
    (points.length > 1 ? `<path d="M${line}" fill="none" stroke="${BAR_STRONG}" stroke-width="2.600"/>` : '') +
    (points.length ? '' : blankAt('runs-wind', GUTTER, 6, w - GUTTER - EDGE, HIGH - 12)) +
    points.map(dot).join('');
  return chart(w, HIGH, 'Wind above launch in each run', draw, { still: true });
}

function nameOf({ before, run, age }: Told, spot: Spot): string {
  if (before) return run ? `The run from ${age} hours earlier` : 'An older run';
  return `Newest run${run ? `, ${U().clock(feed().clock(spot).t(run.cycle))}` : ''}`;
}
export function RunsPage({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  const day = dayOf(S.t);
  const told = runsOf(spot, day);
  return (
    <>
      <div class="rows">
        {told.map(one => {
          const { before, run, age } = one;
          return (
            <HourRow
              key={before}
              label={before ? <b>{age === null ? '−' : `−${age}`}</b> : <Icon id="check" size={18} weight={3} />}
              w={w}
              signs
              state={before ? undefined : 'open'}
              blank="history"
              bars={run ? ready(launchBars(spot, day, { model: S.model, before })) : unserved('archive')}
              name={nameOf(one, spot)}
            />
          );
        })}
      </div>
      <Svg of={windChart(w, told)} />
    </>
  );
}
