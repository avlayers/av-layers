/** Comparison of the last runs of a forecast for one day. */
import { ready, unserved, type Run } from '@av/feed';
import type { Spot } from '@av/pilot';
import { RULES } from '@av/sky';
import { f, HOUR_MS } from '@av/sky/math';
import { circle, path, words } from '@av/sky/svg';
import { blankAt, Icon, Svg } from '@av/ui';
import { assess } from '../core/assessment.ts';
import { launchBars } from '../core/bars.ts';
import { momentText } from '../core/clock.ts';
import { runAt } from '../core/forecast.ts';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { dayOf, noonOf } from '../core/time.ts';
import { chart, rowIcon } from '../paint/chart.ts';
import { EDGE, GUTTER } from '../paint/sheet.ts';
import { HourRow } from '../parts/HourRow.tsx';

/** Runs before the newest one. */
const BACK = [0, 1, 2, 3, 4] as const;
interface RunRow {
  readonly before: number;
  readonly run: Run | null;
  /** Hours before the newest one. */
  readonly age: number | null;
  /** Wind above launch at the current hour, m/s. */
  readonly aloft: number | null;
}
function runsOf(spot: Spot, day: number): readonly RunRow[] {
  const runs = BACK.map(before => runAt(spot, noonOf(day), { model: S.model, before }));
  const newest = runs[0]?.cycle ?? null;
  return runs.map((run, before) => ({
    before,
    run,
    age: run && newest !== null ? Math.round((newest - run.cycle) / HOUR_MS) : null,
    aloft: run ? (assess(spot, S.t, { model: S.model, before }).facts?.aloft?.speed ?? null) : null
  }));
}

const HIGH = 86;
/** The scale reaches at least this wind, m/s. */
const LEAST_MOST = 11;
/** The time axis covers at least this many hours. */
const MIN_AGE = 12;
function windChart(w: number, told: readonly RunRow[]): string {
  const points = told.flatMap(({ age, aloft }) => (age === null || aloft === null ? [] : [{ age, aloft }]));
  const max = Math.max(LEAST_MOST, ...points.map(({ aloft }) => aloft)) * 1.15;
  const oldest = Math.max(MIN_AGE, ...points.map(({ age }) => age));
  const x = (age: number): number => w - EDGE - 26 - (age / oldest) * (w - GUTTER - EDGE - 60);
  const y = (speed: number): number => HIGH - 22 - (speed / max) * (HIGH - 40);
  const line = points.map(({ age, aloft }) => `${f(x(age))} ${f(y(aloft))}`).join('L');
  const dot = ({ age, aloft }: (typeof points)[number]): string => {
    const at = x(age);
    return (
      circle('run-dot', at, y(aloft), age ? 4 : 6, { newest: !age }) +
      words('value', at, y(aloft) - 10, format().wind(aloft), { size: 'md', anchor: 'middle' }) +
      words('label', at, HIGH - 5, age ? `−${age}` : '0', { size: 'xs', anchor: 'middle' })
    );
  };
  const box = { x: GUTTER, y: 6, width: w - GUTTER - EDGE, height: HIGH - 12 };
  const label = `Wind ${format().rise(RULES.aloft)} above launch in each run`;
  const draw = (): string =>
    rowIcon('aloft', 0, HIGH - 26, label) +
    words('axis-number', GUTTER / 2, HIGH / 2 + 14, `+${format().up(RULES.aloft)}`, { size: 'xs', anchor: 'middle' }) +
    (points.length > 1 ? path('model-line', `M${line}`) : '') +
    (points.length ? '' : blankAt('runs-wind', box)) +
    points.map(dot).join('');
  return chart(w, HIGH, draw, { label, still: true });
}

function nameOf({ before, run, age }: RunRow): string {
  if (before) return run ? `The run from ${age} hours earlier` : 'An older run';
  return `Newest run${run ? `, ${momentText(run.cycle)}` : ''}`;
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
              label={before ? <b>{age === null ? '−' : `−${age}`}</b> : <Icon id="check" size="sm" bold />}
              w={w}
              signs
              state={before ? undefined : 'open'}
              blank="history"
              bars={run ? ready(launchBars(spot, day, { model: S.model, before })) : unserved('archive')}
              name={nameOf(one)}
            />
          );
        })}
      </div>
      <Svg of={windChart(w, told)} />
    </>
  );
}
