/** Do the forecasts agree? One row of hours for each, and their lift and their gusts laid over each other. */
import { blank, ready, type Run } from '@av/feed';
import type { Spot } from '@av/pilot';
import { RULES } from '@av/sky';
import { clamp, f, mix, soft } from '@av/sky/math';
import { Blank, Svg } from '@av/ui';
import { launchBars } from '../core/bars.ts';
import { S } from '../core/state.ts';
import { dayOf, HOURS, noonOf } from '../core/time.ts';
import { dayLooks, feed, runAt, U, type Look } from '../core/world.ts';
import {
  BAR_STRONG,
  chart,
  EDGE,
  GUTTER,
  limitLine,
  LINE,
  nowOn,
  pill,
  pillWidth,
  sign,
  type Hours
} from '../paint/chart.ts';
import { scaleOf } from '../paint/sky/index.ts';
import { INK } from '../paint/text.ts';
import { HourRow } from '../parts/HourRow.tsx';

interface Told {
  readonly run: Run;
  readonly looks: readonly Look[];
  /** The one the rest of the app shows. */
  readonly isUsed: boolean;
  /** Reaches this day. */
  readonly isKnown: boolean;
}
/** Every forecast has its own dash, in the order of the rows. */
const DASHES = ['', '6 4', '2 4', '9 3 2 3', '1 5'];
const dash = (n: number): string => {
  const pattern = DASHES[n % DASHES.length];
  return pattern ? ` stroke-dasharray="${pattern}"` : '';
};

/** At the orange line every forecast says its own number, with its grid in front of it. */
function numbers(
  told: readonly Told[],
  w: number,
  y: number,
  say: (look: Look) => string,
  isOver: (look: Look) => boolean = () => false
): string {
  const { i, x: line, side } = nowOn(w);
  let x = line;
  return told
    .map(({ run, looks }) => {
      const look = looks[i]!;
      const words = say(look);
      const style = { tag: String(run.gridKm), ...(isOver(look) ? { verdict: 'care' as const } : {}) };
      const wide = pillWidth(words, style);
      const isOut = side > 0 && x + wide > w - EDGE;
      const art = isOut ? '' : pill(x, y, side, words, style);
      x += side * (wide + 3);
      return art;
    })
    .join('');
}

const LIFT_H = 118;
const GROUND_H = 4;
/** There is lift: a climb that carries, and no storm. */
const isLifting = ({ facts }: Look): boolean => (facts?.climb ?? 0) >= RULES.climbMin && (facts?.storm ?? 0) < 2;
function liftChart(spot: Spot, w: number, told: readonly Told[]): string {
  const { lo, hi } = scaleOf(spot);
  const y = (z: number): number => LIFT_H - GROUND_H - ((z - lo) / (hi - lo)) * (LIFT_H - 10);
  /* weak lift grows out of the ground, so the hills have no edges */
  const topOf = ({ facts }: Look): number => {
    const share = (facts?.storm ?? 0) >= 2 ? 0 : soft(0.2, 0.5, facts?.climb ?? 0);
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
  const say = (look: Look): string => {
    const { facts } = look;
    if (!facts) return '?';
    return isLifting(look) && facts.top !== null ? U().height(facts.top) : '0';
  };
  const wide = w - GUTTER - EDGE;
  const draw = (hours: Hours): string => {
    const lines = told.map(({ looks }) => lineOf(looks, hours));
    const first = f(hours.at(HOURS[0]!));
    return (
      `<rect x="${GUTTER}" width="${wide}" height="${LIFT_H}" fill="var(--wm-sky-top)" fill-opacity=".55"/>` +
      sign('top', 0, LIFT_H, 'Top of lift in each forecast, laid over each other') +
      lines.map(d => `<path d="${d}V${f(y(lo))}H${first}Z" fill="#e8743b" fill-opacity=".34"/>`).join('') +
      lines
        .map(
          (d, n) => `<path d="${d}" stroke="#7a2638" stroke-width="${told[n]!.isUsed ? 2.8 : 1.6}"${dash(n)} ${LINE}/>`
        )
        .join('') +
      `<path d="M${GUTTER} ${f(y(spot.alt))}H${w - EDGE}" stroke="${INK}" stroke-width="1.500" stroke-dasharray=".5 5" stroke-linecap="round"/>` +
      `<rect x="${GUTTER}" y="${LIFT_H - GROUND_H}" width="${wide}" height="${GROUND_H}" fill="var(--wm-ground)"/>`
    );
  };
  return chart(w, LIFT_H, 'Top of lift in each forecast', draw, { over: numbers(told, w, 16, say) });
}

const GUSTS_H = 74;
/** The chart shows at least this much wind, m/s. */
const LEAST_MOST = 13.3;
/** Gusts are not forecast beyond the third day: there it is the mean wind, and the sign says so. */
const gustOf = ({ facts }: Look): number | null => facts?.gust ?? facts?.wind?.speed ?? null;
function gustChart(w: number, told: readonly Told[]): string {
  const limit = S.limits.gust;
  const most = Math.max(LEAST_MOST, limit * 1.3);
  const y = (speed: number): number => GUSTS_H - 6 - clamp(speed / most) * (GUSTS_H - 14);
  const hasGusts = told.some(({ looks }) => looks.some(({ facts }) => facts?.gust != null));
  const name = hasGusts
    ? 'Gusts in each forecast. Dotted: your limit'
    : 'Wind on launch in each forecast. No gusts this far ahead. Dotted: your gust limit';
  const draw = ({ at }: Hours): string => {
    /* one point for every hour that has a value */
    const points = (value: (i: number) => number | null): readonly string[] =>
      HOURS.flatMap((hour, i) => {
        const speed = value(i);
        return speed === null ? [] : [`${f(at(hour))} ${f(y(speed))}`];
      });
    const edge = (pick: (...values: number[]) => number) =>
      points(i => {
        const gusts = told.map(({ looks }) => gustOf(looks[i]!)).filter(gust => gust !== null);
        return gusts.length ? pick(...gusts) : null;
      });
    const band = [...edge(Math.max), ...[...edge(Math.min)].reverse()].join('L');
    return (
      sign('sock', 0, GUSTS_H, name) +
      (band ? `<path d="M${band}Z" fill="${BAR_STRONG}" fill-opacity=".25"/>` : '') +
      limitLine(y(limit), w) +
      told
        .map(({ looks, isUsed }, n) => {
          const d = points(i => gustOf(looks[i]!)).join('L');
          return `<path d="M${d}" stroke="${BAR_STRONG}" stroke-width="${isUsed ? 3.2 : 1.7}"${dash(n)} ${LINE}/>`;
        })
        .join('')
    );
  };
  const say = (look: Look): string => {
    const gust = gustOf(look);
    return gust === null ? '?' : U().wind(gust);
  };
  const isOver = (look: Look): boolean => (gustOf(look) ?? 0) > limit;
  return chart(w, GUSTS_H, 'Gusts in each forecast', draw, { over: numbers(told, w, 15, say, isOver) });
}

export function ModelsPage({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  const runs = feed().runs(spot);
  if (runs.state !== 'ready') return <Blank icon="models" label="Forecast models" size="tile" />;
  const day = dayOf(S.t);
  const used = S.model ?? runAt(spot, noonOf(day))?.model;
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
