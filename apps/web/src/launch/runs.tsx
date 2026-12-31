/** Comparison of the last runs of a forecast for one day. */
import type { Choice, Run } from '@av/feed';
import { quantity, type Spot } from '@av/pilot';
import { RULES, UNKNOWN } from '@av/air';
import { f } from '@av/air/math';
import { circle, path, words } from '@av/sky/svg';
import { blankAt, Svg } from '@av/ui';
import { assess } from '../core/assessment.ts';
import { readBars } from '../core/bars.ts';
import { momentParts, momentText } from '../core/clock.ts';
import { chosen } from '../core/feed.ts';
import { runAt } from '../core/forecast.ts';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { dayOf, noonOf } from '../core/time.ts';
import { chart, hourScale, rowIcon, windScale } from '../paint/chart.ts';
import { EDGE, GUTTER } from '../paint/sheet.ts';
import { HourRow, HourRows } from '../parts/HourRow.tsx';

/** Runs before the newest one. */
const BACK = [0, 1, 2, 3, 4] as const;
interface RunRow {
  readonly before: number;
  readonly choice: Choice;
  readonly run: Run | null;
  /** Wind above launch at the current hour, m/s. */
  readonly aloft: number | null;
}
/** The newest forecast of a day, and the earlier runs of its model. */
function runsOf(spot: Spot, day: number): readonly RunRow[] {
  const newest = runAt(spot, noonOf(day));
  return BACK.map(before => {
    const choice = before && newest ? { model: newest.model, before } : chosen();
    const run = before ? newest && runAt(spot, noonOf(day), choice) : newest;
    const aloft = run ? (assess(spot, S.t, choice).facts?.aloft?.speed ?? null) : null;
    return { before, choice, run, aloft };
  });
}

const HIGH = 86;
/** From the middle of the first and of the last run to the edges of the hours, px. */
const BESIDE = 28;
/** The wind above launch in each run, the newest one on the right. */
function windChart(w: number, told: readonly RunRow[]): string {
  const { units, wind } = format();
  const speeds = told.map(({ aloft }) => aloft);
  const max = windScale(0, speeds);
  const apart = (w - GUTTER - EDGE - 2 * BESIDE) / (BACK.length - 1);
  const x = (before: number): number => w - EDGE - BESIDE - before * apart;
  const y = (speed: number): number => HIGH - 22 - (speed / max) * (HIGH - 40);
  const dots = told.flatMap(({ before, run, aloft }) => {
    if (!run || aloft === null) return [];
    const at = [x(before), y(aloft)] as const;
    const unit = before ? '' : units.wind;
    const art =
      circle('run-dot', ...at, before ? 4 : 6, { newest: !before }) +
      words('value', at[0], at[1] - 10, wind(aloft), { size: 'md', anchor: 'middle' }, unit) +
      words('label', at[0], HIGH - 5, momentParts(run.forced)[1], { size: 'xs', anchor: 'middle' });
    return [{ at, art }];
  });
  const line = dots.map(({ at }) => at.map(f).join(' ')).join('L');
  const [high, unit] = quantity('height', RULES.aloft, units);
  const label = `Wind ${high} ${unit} AGL in each run`;
  const draw = (): string =>
    rowIcon('aloft', 0, HIGH, { name: label, under: [`+${high}`, unit] }) +
    (dots.length > 1 ? path('model-line', `M${line}`) : '') +
    (dots.length ? '' : blankAt('runs-wind', { x: GUTTER, y: 6, width: w - GUTTER - EDGE, height: HIGH - 12 })) +
    dots.map(({ art }) => art).join('');
  return chart(w, HIGH, draw, { label, still: true });
}

/** `Wed 20:00` in two lines. */
function RunName({ run }: { readonly run: Run | null }) {
  const [day, time] = run ? momentParts(run.forced) : ['', UNKNOWN];
  return (
    <span class="model-name">
      <b>{time}</b>
      {day && <small>{day}</small>}
    </span>
  );
}
function nameOf({ before, run }: RunRow): string {
  const made = run ? momentText(run.forced) : '';
  if (before) return run ? `Run of ${made}` : 'Older run';
  return run ? `Newest run, ${made}` : 'Newest run';
}
export function RunsPage({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  const day = dayOf(S.t);
  const told = runsOf(spot, day);
  return (
    <>
      <HourRows w={w}>
        {told.map(one => (
          <HourRow
            key={one.before}
            label={<RunName run={one.run} />}
            w={w}
            signs
            bars={readBars(spot, day, one.choice)}
            name={nameOf(one)}
          />
        ))}
      </HourRows>
      <Svg of={hourScale(w)} />
      <Svg of={windChart(w, told)} />
    </>
  );
}
