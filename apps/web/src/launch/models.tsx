/** Comparison of the forecast models: a row of hours for each, and their lift and gusts in one chart each. */
import { blank, ready, type Run } from '@av/feed';
import { isLifting, warns, windVerdict, type Spot, type Verdict } from '@av/pilot';
import { isStormy } from '@av/sky';
import { clamp, f, mix, soft } from '@av/sky/math';
import { path, rect } from '@av/sky/svg';
import { Blank, Svg } from '@av/ui';
import { launchBars } from '../core/bars.ts';
import { S } from '../core/state.ts';
import { dayOf, HOURS, noonOf } from '../core/time.ts';
import { dayLooks, feed, limitsNow, runAt, U, type Look } from '../core/world.ts';
import { chart, limitLine, nowOn, pill, pillWidth, rowIcon, type Hours } from '../paint/chart.ts';
import { EDGE, GUTTER } from '../paint/sheet.ts';
import { scaleOf } from '../paint/sky/index.ts';
import { HourRow } from '../parts/HourRow.tsx';

interface Told {
  readonly run: Run;
  readonly looks: readonly Look[];
  /** The model of the rest of the app. */
  readonly isUsed: boolean;
  /** Has data for this day. */
  readonly isKnown: boolean;
}
/** Models are told apart by the dashes of their lines. The stylesheet has this many patterns. */
const PATTERNS = 5;
const lookOf = ({ isUsed }: Told, n: number) => ({ pattern: String(n % PATTERNS), used: isUsed });

/** The value of each model beside the time line, with its grid size. */
function numbers(
  told: readonly Told[],
  w: number,
  y: number,
  say: (look: Look) => string,
  verdictOf: (look: Look) => Verdict = () => 'ok'
): string {
  const { i, x: line, side } = nowOn(w);
  let x = line;
  return told
    .map(({ run, looks }) => {
      const look = looks[i]!;
      const text = say(look);
      const style = { tag: String(run.gridKm), verdict: verdictOf(look) };
      const wide = pillWidth(text, style);
      const isOut = side > 0 && x + wide > w - EDGE;
      const art = isOut ? '' : pill(x, y, side, text, style);
      x += side * (wide + 3);
      return art;
    })
    .join('');
}

const LIFT_H = 118;
const GROUND_H = 4;
function liftChart(spot: Spot, w: number, told: readonly Told[]): string {
  const { lo, hi } = scaleOf(spot);
  const y = (z: number): number => LIFT_H - GROUND_H - ((z - lo) / (hi - lo)) * (LIFT_H - 10);
  /* weak lift is drawn lower, so a line has no steps */
  const topOf = ({ facts }: Look): number => {
    const share = isStormy(facts?.storm) ? 0 : soft(0.2, 0.5, facts?.climb ?? 0);
    return mix(lo, facts?.top ?? lo, share);
  };
  const lineOf = (looks: readonly Look[], { at }: Hours): string =>
    looks.reduce((d, look, i) => {
      const [x, now] = [at(HOURS[i]!), f(y(topOf(look)))];
      if (i === 0) return `M${f(x)} ${now}`;
      const from = at(HOURS[i - 1]!);
      const middle = f((from + x) / 2);
      return `${d}C${middle} ${f(y(topOf(looks[i - 1]!)))} ${middle} ${now} ${f(x)} ${now}`;
    }, '');
  const say = ({ facts }: Look): string => {
    if (!facts || facts.climb === null) return '?';
    return isLifting(facts) && facts.top !== null ? U().height(facts.top) : '0';
  };
  const width = w - GUTTER - EDGE;
  const draw = (hours: Hours): string => {
    const lines = told.map(({ looks }) => lineOf(looks, hours));
    const first = f(hours.at(HOURS[0]!));
    return (
      rect('chart-sky', { x: GUTTER, width, height: LIFT_H }) +
      rowIcon('top', 0, LIFT_H, 'Top of lift in each forecast') +
      lines.map(d => path('model-lift', `${d}V${f(y(lo))}H${first}Z`)).join('') +
      lines.map((d, n) => path('model-line lift-line', d, lookOf(told[n]!, n))).join('') +
      path('launch-line', `M${GUTTER} ${f(y(spot.alt))}H${w - EDGE}`) +
      rect('chart-ground', { x: GUTTER, y: LIFT_H - GROUND_H, width, height: GROUND_H })
    );
  };
  return chart(w, LIFT_H, draw, { label: 'Top of lift in each forecast', over: numbers(told, w, 16, say) });
}

const GUSTS_H = 74;
/** The scale reaches at least this wind, m/s. */
const LEAST_MOST = 13.3;
/** Gusts are not forecast beyond the third day. Then the chart shows the mean wind, against the limit for it. */
function gustChart(w: number, told: readonly Told[]): string {
  const hasGusts = told.some(({ looks }) => looks.some(({ facts }) => facts?.gust != null));
  const what = hasGusts ? 'gust' : 'wind';
  const limit = S.limits[what];
  const speedOf = ({ facts }: Look): number | null => (hasGusts ? facts?.gust : facts?.wind?.speed) ?? null;
  const most = Math.max(LEAST_MOST, limit * 1.3);
  const y = (speed: number): number => GUSTS_H - 6 - clamp(speed / most) * (GUSTS_H - 14);
  const label = hasGusts ? 'Gusts in each forecast' : 'Wind on launch in each forecast, without gusts';
  const draw = ({ at }: Hours): string => {
    const points = (value: (i: number) => number | null): readonly string[] =>
      HOURS.flatMap((hour, i) => {
        const speed = value(i);
        return speed === null ? [] : [`${f(at(hour))} ${f(y(speed))}`];
      });
    const edge = (pick: (...values: number[]) => number) =>
      points(i => {
        const speeds = told.map(({ looks }) => speedOf(looks[i]!)).filter(speed => speed !== null);
        return speeds.length ? pick(...speeds) : null;
      });
    const band = [...edge(Math.max), ...[...edge(Math.min)].reverse()].join('L');
    const line = (one: Told, n: number): string => {
      const d = points(i => speedOf(one.looks[i]!)).join('L');
      return d && path('model-line', `M${d}`, lookOf(one, n));
    };
    return (
      rowIcon('sock', 0, GUSTS_H, `${label}. Dotted: your limit`) +
      (band && path('model-range', `M${band}Z`)) +
      limitLine(y(limit), w) +
      told.map(line).join('')
    );
  };
  const say = (look: Look): string => {
    const speed = speedOf(look);
    return speed === null ? '?' : U().wind(speed);
  };
  const verdictOf = (look: Look): Verdict => {
    const speed = speedOf(look);
    if (speed === null) return 'unknown';
    const verdict = hasGusts ? windVerdict(limitsNow(), 0, speed) : windVerdict(limitsNow(), speed);
    return warns(verdict) ? verdict : 'ok';
  };
  return chart(w, GUSTS_H, draw, { label, over: numbers(told, w, 15, say, verdictOf) });
}

export function ModelsPage({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  const runs = feed().runs(spot);
  if (runs.state !== 'ready') return <Blank icon="models" label="Forecast models" size="tile" />;
  const day = dayOf(S.t);
  const used = runAt(spot, noonOf(day))?.model ?? S.model;
  const all = runs.value.map((run): Told => {
    const looks = dayLooks(spot, day, { model: run.model });
    return { run, looks, isUsed: run.model === used, isKnown: looks.some(({ facts }) => facts) };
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
            name={`${name}, ${gridKm} km grid${isKnown ? '' : ', does not reach this day'}`}
          />
        ))}
      </div>
      <Svg of={liftChart(spot, w, told)} />
      <Svg of={gustChart(w, told)} />
    </>
  );
}
