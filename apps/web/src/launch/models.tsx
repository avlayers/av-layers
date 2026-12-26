/** Comparison of the forecast models: a row of hours for each, and their lift and gusts in one chart each. */
import { blank, ready, type Run } from '@av/feed';
import { isLifting, isWarning, windVerdict, type Spot, type Verdict } from '@av/pilot';
import { isStormy } from '@av/sky';
import { clamp, f, mix, smoothstep } from '@av/sky/math';
import { path, rect } from '@av/sky/svg';
import { Blank, Svg } from '@av/ui';
import { assessDay, type Assessment } from '../core/assessment.ts';
import { launchBars } from '../core/bars.ts';
import { msOf } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { runAt } from '../core/forecast.ts';
import { format, heightText } from '../core/format.ts';
import { limitsNow } from '../core/limits.ts';
import { S } from '../core/state.ts';
import { dayHours, dayOf, noonOf } from '../core/time.ts';
import { chart, hourBand, hourLine, limitLine, nowOn, pill, pillWidth, rowIcon, type Hours } from '../paint/chart.ts';
import { EDGE, GUTTER } from '../paint/sheet.ts';
import { scaleOf } from '../paint/sky/index.ts';
import { HourRow } from '../parts/HourRow.tsx';
import { meteoblue, windy } from '../places/elsewhere.ts';
import { Tile } from './Tile.tsx';

interface ModelRow {
  readonly run: Run;
  readonly assessments: readonly Assessment[];
  /** The model of the rest of the app. */
  readonly isUsed: boolean;
  /** Has data for this day. */
  readonly isKnown: boolean;
}
/** Models are told apart by the dashes of their lines. The stylesheet has this many patterns. @internal */
export const PATTERNS = 5;
const lineStyle = ({ isUsed }: ModelRow, n: number) => ({ pattern: String(n % PATTERNS), used: isUsed });

/** The value of each model beside the time line, with its grid size. Those without room on one side are on the other. */
function numbers(
  told: readonly ModelRow[],
  w: number,
  y: number,
  textOf: (assessment: Assessment) => string,
  verdictOf: (assessment: Assessment) => Verdict = () => 'ok'
): string {
  const { i, x: line, side } = nowOn(w);
  /* where the next one starts on the right and on the left of the line */
  const next = { [1]: line, [-1]: line };
  const sides = side > 0 ? ([1, -1] as const) : ([-1, 1] as const);
  return told
    .map(({ run, assessments }) => {
      const assessment = assessments[i]!;
      const text = textOf(assessment);
      const style = { tag: String(run.gridKm), verdict: verdictOf(assessment) };
      const wide = pillWidth(text, style) + 6;
      const free = sides.find(way => (way > 0 ? next[1] + wide <= w - EDGE : next[-1] - wide >= GUTTER));
      if (!free) return '';
      const x = next[free];
      next[free] = x + free * (wide - 3);
      return pill(x, y, free, text, style);
    })
    .join('');
}

const LIFT_H = 118;
const GROUND_H = 4;
function liftChart(spot: Spot, w: number, told: readonly ModelRow[]): string {
  const { lo, hi } = scaleOf(spot);
  const y = (z: number): number => LIFT_H - GROUND_H - ((z - lo) / (hi - lo)) * (LIFT_H - 10);
  /* weak lift is drawn lower, so a line has no steps */
  const topOf = ({ facts }: Assessment): number => {
    const share = isStormy(facts?.storm) ? 0 : smoothstep(0.2, 0.5, facts?.climb ?? 0);
    return mix(lo, facts?.top ?? lo, share);
  };
  const lineOf = (assessments: readonly Assessment[], { nth }: Hours): string =>
    assessments.reduce((d, assessment, i) => {
      const [x, now] = [nth(i), f(y(topOf(assessment)))];
      if (i === 0) return `M${f(x)} ${now}`;
      const from = nth(i - 1);
      const middle = f((from + x) / 2);
      return `${d}C${middle} ${f(y(topOf(assessments[i - 1]!)))} ${middle} ${now} ${f(x)} ${now}`;
    }, '');
  const textOf = ({ facts }: Assessment): string => {
    if (!facts || facts.climb === null) return '?';
    return isLifting(facts) && facts.top !== null ? heightText(facts.top, spot) : '–';
  };
  const width = w - GUTTER - EDGE;
  const draw = (hours: Hours): string => {
    const lines = told.map(({ assessments }) => lineOf(assessments, hours));
    const first = f(hours.nth(0));
    return (
      rect('chart-sky', { x: GUTTER, width, height: LIFT_H }) +
      rowIcon('top', 0, LIFT_H, 'Top of lift in each forecast') +
      lines.map(d => path('model-lift', `${d}V${f(y(lo))}H${first}Z`)).join('') +
      lines.map((d, n) => path('model-line lift-line', d, lineStyle(told[n]!, n))).join('') +
      path('launch-line', `M${GUTTER} ${f(y(spot.alt))}H${w - EDGE}`) +
      rect('chart-ground', { x: GUTTER, y: LIFT_H - GROUND_H, width, height: GROUND_H })
    );
  };
  return chart(w, LIFT_H, draw, { label: 'Top of lift in each forecast', over: numbers(told, w, 16, textOf) });
}

const GUSTS_H = 74;
/** The scale reaches at least this wind, m/s. */
const LEAST_MOST = 13.3;
/** Gusts are not forecast beyond the third day. Then the chart shows the mean wind, against the limit for it. */
function gustChart(w: number, told: readonly ModelRow[]): string {
  const hasGusts = told.some(({ assessments }) => assessments.some(({ facts }) => facts?.gust != null));
  const what = hasGusts ? 'gust' : 'wind';
  const limit = limitsNow()[what];
  const speedOf = ({ facts }: Assessment): number | null => (hasGusts ? facts?.gust : facts?.wind?.speed) ?? null;
  const max = Math.max(LEAST_MOST, limit * 1.3);
  const y = (speed: number): number => GUSTS_H - 6 - clamp(speed / max) * (GUSTS_H - 14);
  const label = hasGusts ? 'Gusts in each forecast' : 'Wind at launch in each forecast, without gusts';
  const speeds = told.map(({ assessments }) => assessments.map(speedOf));
  const edge = (pick: (...values: number[]) => number) =>
    dayHours().map((_, i) => {
      const known = speeds.map(ofModel => ofModel[i]!).filter(speed => speed !== null);
      return known.length ? pick(...known) : null;
    });
  const draw = (hours: Hours): string =>
    rowIcon(hasGusts ? 'gust' : 'sock', 0, GUSTS_H, `${label}. Dotted: your limit`) +
    path('model-range', hourBand(edge(Math.min), edge(Math.max), hours, y)) +
    limitLine(y(limit), w) +
    told.map((one, n) => path('model-line', hourLine(speeds[n]!, hours, y), lineStyle(one, n))).join('');
  const textOf = (assessment: Assessment): string => {
    const speed = speedOf(assessment);
    return speed === null ? '?' : format().wind(speed);
  };
  const verdictOf = (assessment: Assessment): Verdict => {
    const speed = speedOf(assessment);
    if (speed === null) return 'unknown';
    const verdict = hasGusts ? windVerdict(limitsNow(), 0, speed) : windVerdict(limitsNow(), speed);
    return isWarning(verdict) ? verdict : 'ok';
  };
  return chart(w, GUSTS_H, draw, { label, over: numbers(told, w, 15, textOf, verdictOf) });
}

export function ModelsPage({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  const runs = feed().runs(spot);
  if (runs.state !== 'ready') return <Blank icon="models" label="Forecast models" size="tile" />;
  const day = dayOf(S.t);
  const used = runAt(spot, noonOf(day))?.model ?? S.model;
  const all = runs.value.map((run): ModelRow => {
    const assessments = assessDay(spot, day, { model: run.model });
    return { run, assessments, isUsed: run.model === used, isKnown: assessments.some(({ facts }) => facts) };
  });
  const told = all.filter(({ isKnown }) => isKnown);
  return (
    <>
      <div class="rows">
        {all.map(({ run: { model, name, gridKm }, isUsed, isKnown }) => (
          <HourRow
            key={model}
            label={gridKm}
            w={w}
            h={28}
            act={`model:${model}`}
            state={isUsed ? 'open' : 'dim'}
            signs
            bars={isKnown ? ready(launchBars(spot, day, { model })) : blank('outside')}
            name={`${name}, ${gridKm} km grid${isKnown ? '' : ', ends before this day'}`}
          />
        ))}
      </div>
      <Svg of={liftChart(spot, w, told)} />
      <Svg of={gustChart(w, told)} />
      <div class="tiles">
        <Tile
          icon="globe"
          label="Windy"
          name="Wind at launch in Windy"
          href={windy(spot, used, msOf(S.t), Date.now())}
        />
        <Tile icon="globe" label="Meteoblue" name="Wind at launch in Meteoblue" href={meteoblue(spot)} />
      </div>
    </>
  );
}
