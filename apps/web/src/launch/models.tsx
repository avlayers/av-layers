/** Comparison of the forecast models: their hours, and their lift and gusts in one chart each. */
import type { Run } from '@av/feed';
import { isLifting, windVerdict, type Spot, type Verdict } from '@av/pilot';
import { drawnShare, isStormy, UNKNOWN } from '@av/sky';
import { f, mix } from '@av/sky/math';
import { path, rect } from '@av/sky/svg';
import { Blank, Svg } from '@av/ui';
import { assessDay, type Assessment } from '../core/assessment.ts';
import { readBars } from '../core/bars.ts';
import { msOf } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { runAt } from '../core/forecast.ts';
import { format, heightText } from '../core/format.ts';
import { limitsNow } from '../core/limits.ts';
import { S } from '../core/state.ts';
import { dayHours, dayOf, noonOf } from '../core/time.ts';
import {
  chart,
  hourBand,
  hourLine,
  limitLine,
  nowOn,
  pill,
  pillWidth,
  rowIcon,
  windScale,
  type Hours
} from '../paint/chart.ts';
import { EDGE, GUTTER } from '../paint/sheet.ts';
import { scaleOf } from '../paint/sky/index.ts';
import { familyOf } from '../parts/ModelName.tsx';
import { ModelRows } from '../parts/ModelRows.tsx';
import { meteoblue, windy } from '../places/elsewhere.ts';
import { Tile } from './Tile.tsx';

interface ModelRow {
  readonly run: Run;
  readonly assessments: readonly Assessment[];
  /** The model of the rest of the app. */
  readonly isUsed: boolean;
}
/** ICON, or with two of them ICON 2 and ICON 7. */
function shortName({ model, name, gridKm }: Run, all: readonly ModelRow[]): string {
  const family = familyOf(name);
  const isAlone = all.every(({ run }) => run.model === model || familyOf(run.name) !== family);
  return isAlone ? family : `${family} ${gridKm}`;
}
/** Models are told apart by the dashes of their lines. The stylesheet has this many patterns. @internal */
export const PATTERNS = 5;
const lineStyle = ({ isUsed }: ModelRow, n: number) => ({ pattern: String(n % PATTERNS), used: isUsed });

/** What a model says at an hour: a value, null for no lift, undefined if it is not known. */
interface Answer {
  readonly value: number | null | undefined;
  readonly text: string;
  readonly verdict?: Verdict;
}
interface Told extends Answer {
  readonly tag: string;
}
/** Answers beside the time line. Those without room on one side are on the other. Null if they do not fit. */
function besideLine(all: readonly Told[], w: number, y: number): string | null {
  const { x: line, side } = nowOn(w);
  /* where the next one starts on the right and on the left of the line */
  const next = { [1]: line, [-1]: line };
  const sides = side > 0 ? ([1, -1] as const) : ([-1, 1] as const);
  const out: string[] = [];
  for (const { text, tag, verdict } of all) {
    const wide = pillWidth(text, { tag, verdict }) + 6;
    const free = sides.find(way => (way > 0 ? next[1] + wide <= w - EDGE : next[-1] - wide >= GUTTER));
    if (!free) return null;
    const x = next[free];
    next[free] = x + free * (wide - 3);
    out.push(pill(x, y, free, text, { tag, verdict }));
  }
  return out.join('');
}
/** From the lowest value to the highest. */
function rangeOf(all: readonly Answer[]): Told {
  const known = all.filter(({ value }) => value !== undefined).toSorted((a, b) => (a.value ?? 0) - (b.value ?? 0));
  const [low, high] = [known[0], known.at(-1)];
  if (!low || !high) return { tag: 'Others', value: undefined, text: UNKNOWN };
  const between = low.value === null ? '/' : '–';
  return { ...high, tag: 'Others', text: low.text === high.text ? high.text : low.text + between + high.text };
}
/** What each model says at the open hour. If that does not fit, the one of the rest of the app and the range of the others. */
function numbers(
  told: readonly ModelRow[],
  w: number,
  y: number,
  answerOf: (assessment: Assessment) => Answer
): string {
  const { i } = nowOn(w);
  const answers = told.map(({ run, assessments, isUsed }) => ({
    ...answerOf(assessments[i]!),
    tag: shortName(run, told),
    isUsed
  }));
  const [used, others] = [answers.filter(({ isUsed }) => isUsed), answers.filter(({ isUsed }) => !isUsed)];
  return besideLine(answers, w, y) ?? besideLine([...used, rangeOf(others)], w, y) ?? '';
}

const LIFT = 'Top of lift in each forecast';
const LIFT_H = 118;
const GROUND_H = 4;
function liftChart(spot: Spot, w: number, told: readonly ModelRow[]): string {
  const { lo, hi } = scaleOf(spot);
  const y = (z: number): number => LIFT_H - GROUND_H - ((z - lo) / (hi - lo)) * (LIFT_H - 10);
  const topOf = ({ facts }: Assessment): number | null => {
    if (!facts || facts.climb === null) return null;
    const share = isStormy(facts.storm) ? 0 : drawnShare(facts.climb);
    return share && facts.top === null ? null : mix(lo, facts.top ?? lo, share);
  };
  const answerOf = ({ facts }: Assessment): Answer => {
    if (facts && facts.climb !== null && !isLifting(facts)) return { value: null, text: '–' };
    const top = facts?.climb == null ? null : facts.top;
    return top === null ? { value: undefined, text: UNKNOWN } : { value: top, text: heightText(top, spot) };
  };
  const width = w - GUTTER - EDGE;
  const draw = (hours: Hours): string => {
    const tops = told.map(({ assessments }) => assessments.map(topOf));
    const below = (values: readonly (number | null)[]) => values.map(top => (top === null ? null : lo));
    return (
      rect('chart-sky', { x: GUTTER, width, height: LIFT_H }) +
      rowIcon('top', 0, LIFT_H, { name: LIFT, under: [format().units.height] }) +
      tops.map(values => path('model-lift', hourBand(below(values), values, hours, y))).join('') +
      tops
        .map((values, n) => path('model-line lift-line', hourLine(values, hours, y), lineStyle(told[n]!, n)))
        .join('') +
      path('launch-line', `M${GUTTER} ${f(y(spot.alt))}H${w - EDGE}`) +
      rect('chart-ground', { x: GUTTER, y: LIFT_H - GROUND_H, width, height: GROUND_H })
    );
  };
  return chart(w, LIFT_H, draw, { label: LIFT, over: numbers(told, w, 16, answerOf) });
}

const GUSTS_H = 74;
function gustChart(w: number, told: readonly ModelRow[]): string {
  const limit = limitsNow().gust;
  const gustOf = ({ facts }: Assessment): number | null => facts?.gust ?? null;
  const label = 'Gusts in each forecast';
  const gusts = told.map(({ assessments }) => assessments.map(gustOf));
  const max = windScale(limit, gusts.flat());
  const y = (speed: number): number => GUSTS_H - 6 - (speed / max) * (GUSTS_H - 14);
  const edge = (pick: (...values: number[]) => number) =>
    dayHours().map((_, i) => {
      const known = gusts.map(ofModel => ofModel[i]!).filter(gust => gust !== null);
      return known.length ? pick(...known) : null;
    });
  const draw = (hours: Hours): string =>
    rowIcon('gust', 0, GUSTS_H, { name: `${label}. Dotted: limit`, under: [format().units.wind] }) +
    path('model-range', hourBand(edge(Math.min), edge(Math.max), hours, y)) +
    limitLine(y(limit), w) +
    told.map((one, n) => path('model-line', hourLine(gusts[n]!, hours, y), lineStyle(one, n))).join('');
  const answerOf = (assessment: Assessment): Answer => {
    const gust = gustOf(assessment);
    if (gust === null) return { value: undefined, text: UNKNOWN };
    return { value: gust, text: format().wind(gust), verdict: windVerdict(limitsNow(), 0, gust) };
  };
  return chart(w, GUSTS_H, draw, { label, over: numbers(told, w, 15, answerOf) });
}

export function ModelsPage({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  const runs = feed().runs(spot);
  if (runs.state !== 'ready') return <Blank icon="models" label="No model data" size="tile" />;
  const day = dayOf(S.t);
  const used = runAt(spot, noonOf(day))?.model;
  const all = runs.value.map((run): ModelRow => {
    return { run, assessments: assessDay(spot, day, { model: run.model, before: 0 }), isUsed: run.model === used };
  });
  const told = all.filter(({ assessments }) => assessments.some(({ facts }) => facts));
  return (
    <>
      <ModelRows runs={runs.value} best={used} day={day} barsFor={choice => readBars(spot, day, choice)} w={w} signs />
      <Svg of={liftChart(spot, w, told)} />
      <Svg of={gustChart(w, told)} />
      <div class="tiles">
        <Tile icon="globe" label="Windy" name="Open in Windy" href={windy(spot, used ?? null, msOf(S.t), Date.now())} />
        <Tile icon="globe" label="Meteoblue" name="Open in Meteoblue" href={meteoblue(spot)} />
      </div>
    </>
  );
}
