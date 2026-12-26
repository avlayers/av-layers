/** Comparison of the last runs of a forecast for one day. */
import type { Choice, Run } from '@av/feed';
import type { Spot } from '@av/pilot';
import { RULES } from '@av/sky';
import { f, HOUR_MS } from '@av/sky/math';
import { circle, path, words } from '@av/sky/svg';
import { blankAt, Icon, Svg } from '@av/ui';
import { assess } from '../core/assessment.ts';
import { readBars } from '../core/bars.ts';
import { momentText } from '../core/clock.ts';
import { chosen } from '../core/feed.ts';
import { runAt } from '../core/forecast.ts';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { dayOf, noonOf } from '../core/time.ts';
import { chart, rowIcon, windScale } from '../paint/chart.ts';
import { EDGE, GUTTER } from '../paint/sheet.ts';
import { HourRow } from '../parts/HourRow.tsx';

/** Runs before the newest one. */
const BACK = [0, 1, 2, 3, 4] as const;
interface RunRow {
  readonly before: number;
  readonly choice: Choice;
  readonly run: Run | null;
  /** Hours before the newest one. */
  readonly age: number | null;
  /** Wind above launch at the current hour, m/s. */
  readonly aloft: number | null;
}
/** The newest forecast of a day, and the earlier runs of its model. */
function runsOf(spot: Spot, day: number): readonly RunRow[] {
  const newest = runAt(spot, noonOf(day));
  return BACK.map(before => {
    const choice = before && newest ? { model: newest.model, before } : chosen();
    const run = before ? newest && runAt(spot, noonOf(day), choice) : newest;
    return {
      before,
      choice,
      run,
      age: run && newest ? Math.round((newest.cycle - run.cycle) / HOUR_MS) : null,
      aloft: run ? (assess(spot, S.t, choice).facts?.aloft?.speed ?? null) : null
    };
  });
}

const HIGH = 86;
/** The time axis covers at least this many hours. */
const MIN_AGE = 12;
function windChart(w: number, told: readonly RunRow[]): string {
  const points = told.flatMap(({ age, aloft }) => (age === null || aloft === null ? [] : [{ age, aloft }]));
  const max = windScale(
    0,
    points.map(({ aloft }) => aloft)
  );
  const oldest = Math.max(MIN_AGE, ...points.map(({ age }) => age));
  const x = (age: number): number => w - EDGE - 26 - (age / oldest) * (w - GUTTER - EDGE - 60);
  const y = (speed: number): number => HIGH - 22 - (speed / max) * (HIGH - 40);
  const line = points.map(({ age, aloft }) => `${f(x(age))} ${f(y(aloft))}`).join('L');
  const dot = ({ age, aloft }: (typeof points)[number]): string => {
    const at = x(age);
    return (
      circle('run-dot', at, y(aloft), age ? 4 : 6, { newest: !age }) +
      words('value', at, y(aloft) - 10, format().wind(aloft), { size: 'md', anchor: 'middle' }) +
      words('label', at, HIGH - 5, age ? `−${age} h` : '0', { size: 'xs', anchor: 'middle' })
    );
  };
  const box = { x: GUTTER, y: 6, width: w - GUTTER - EDGE, height: HIGH - 12 };
  const label = `Wind ${format().rise(RULES.aloft)} above launch in each run`;
  const draw = (): string =>
    rowIcon('aloft', 0, HIGH - 26, label) +
    [`+${format().up(RULES.aloft)}`, format().units.height]
      .map((text, i) =>
        words('axis-number', GUTTER / 2, HIGH / 2 + 14 + i * 13, text, { size: 'xs', anchor: 'middle' })
      )
      .join('') +
    (points.length > 1 ? path('model-line', `M${line}`) : '') +
    (points.length ? '' : blankAt('runs-wind', box)) +
    points.map(dot).join('');
  return chart(w, HIGH, draw, { label, still: true });
}

function nameOf({ before, run, age }: RunRow): string {
  if (before) return run ? `${age} h older` : 'Older run';
  return `Newest run${run ? `, ${momentText(run.cycle)}` : ''}`;
}
export function RunsPage({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  const day = dayOf(S.t);
  const told = runsOf(spot, day);
  return (
    <>
      <div class="rows">
        {told.map(one => {
          const { before, choice, age } = one;
          return (
            <HourRow
              key={before}
              label={before ? <b>{age === null ? '−' : `−${age} h`}</b> : <Icon id="check" size="sm" bold />}
              w={w}
              signs
              state={before ? undefined : 'open'}
              bars={readBars(spot, day, choice)}
              name={nameOf(one)}
            />
          );
        })}
      </div>
      <Svg of={windChart(w, told)} />
    </>
  );
}
