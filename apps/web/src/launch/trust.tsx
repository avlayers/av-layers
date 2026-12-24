/** Two pages about trust. Models: do the forecasts agree? Runs: did the forecast for this day keep changing? */
import { valueOf, type Run } from '@av/feed';
import { clamp, f, mix, soft } from '@av/sky/math';
import type { Spot } from '@av/pilot';
import { Blank, blankAt, Icon, Svg } from '@av/ui';
import { launchBars } from '../core/bars.ts';
import { dayLooks, feed, look, runOn, U, type Look } from '../core/world.ts';
import { S } from '../core/state.ts';
import { dayOf, HOURS } from '../core/time.ts';
import { scaleOf } from '../paint/sky.ts';
import { INK, PAPER, SOFT, text } from '../paint/text.ts';
import { BAR_STRONG, chart, EDGE, GUTTER, limitLine, LINE, nowOn, pill, pillWidth, sign } from './chart.ts';
import { HourRow } from './HourRow.tsx';

/** Every forecast has its own dash, in the order of the rows above. */
const DASHES = ['', '6 4', '2 4', '9 3 2 3', '1 5'];
const dash = (n: number): string =>
  DASHES[n % DASHES.length] ? ` stroke-dasharray="${DASHES[n % DASHES.length]}"` : '';
/** Gusts are not forecast beyond the third day: there it is the mean wind, and the sign says so. */
const gustOf = ({ facts }: Look): number | null => (facts ? (facts.gust ?? facts.wind?.speed ?? null) : null);
interface Told {
  readonly run: Run;
  readonly looks: readonly Look[];
}

export function ModelsPage({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  const runs = feed().runs(spot);
  const day = dayOf(S.t);
  const format = U();
  const now = nowOn(w);
  const used = S.model ?? runOn(day, spot)?.model;
  if (runs.state !== 'ready') return <Blank icon="models" label="Forecast models" size="tile" />;
  const all: readonly Told[] = runs.value.map(run => ({ run, looks: dayLooks(spot, day, { model: run.model }) }));
  const told = all.filter(({ looks }) => looks.some(({ facts }) => facts));
  const scale = scaleOf(spot);
  const high = 118;
  const low = 74;
  const right = w - EDGE;

  const lift = chart(
    w,
    high,
    'Top of lift in each forecast',
    (_, at) => {
      const y = (z: number) => high - 4 - ((z - scale.lo) / (scale.hi - scale.lo)) * (high - 10);
      const hills = told.map(({ run, looks }) => {
        const points = looks.map(
          ({ facts }, i) =>
            [
              at(HOURS[i]!),
              y(
                mix(
                  scale.lo,
                  facts?.top ?? scale.lo,
                  soft(0.2, 0.5, facts?.climb ?? 0) * ((facts?.storm ?? 0) >= 2 ? 0 : 1)
                )
              )
            ] as const
        );
        return {
          run,
          from: points[0]![0],
          line: points
            .map(([x, v], i) => {
              if (!i) return `M${f(x)} ${f(v)}`;
              const before = points[i - 1]!;
              const m = (before[0] + x) / 2;
              return `C${f(m)} ${f(before[1])} ${f(m)} ${f(v)} ${f(x)} ${f(v)}`;
            })
            .join('')
        };
      });
      return (
        `<rect x="${GUTTER}" width="${w - GUTTER - EDGE}" height="${high}" fill="var(--wm-sky-top)" fill-opacity=".55"/>${sign('top', 0, high, 'Top of lift in each forecast, laid over each other')}` +
        hills
          .map(
            ({ line, from }) => `<path d="${line}V${f(y(scale.lo))}H${f(from)}Z" fill="#e8743b" fill-opacity=".34"/>`
          )
          .join('') +
        hills
          .map(
            ({ run, line }, n) =>
              `<path d="${line}" stroke="#7a2638" stroke-width="${run.model === used ? 2.8 : 1.6}"${dash(n)} ${LINE}/>`
          )
          .join('') +
        `<path d="M${GUTTER} ${f(y(spot.alt))}H${right}" stroke="${INK}" stroke-width="1.500" stroke-dasharray=".5 5" stroke-linecap="round"/><rect x="${GUTTER}" y="${high - 4}" width="${w - GUTTER - EDGE}" height="4" fill="var(--wm-ground)"/>`
      );
    },
    each(16, ({ facts }) =>
      facts && (facts.climb ?? 0) >= 0.3 && (facts.storm ?? 0) < 2 && facts.top !== null
        ? format.height(facts.top)
        : facts
          ? '0'
          : '?'
    )
  );

  const outlook = told.every(({ looks }) => looks.every(({ facts }) => !facts || facts.gust === null));
  const gusts = chart(
    w,
    low,
    'Gusts in each forecast',
    (_, at) => {
      const most = Math.max(13.3, S.limits.gust * 1.3);
      const y = (v: number) => low - 6 - clamp(v / most) * (low - 14);
      const known = HOURS.map((_hour, i) => told.map(({ looks }) => gustOf(looks[i]!)).filter(v => v !== null));
      const edge = (pick: (values: number[]) => number) =>
        known.flatMap((values, i) => (values.length ? [`${f(at(HOURS[i]!))} ${f(y(pick(values)))}`] : []));
      const top = edge(values => Math.max(...values));
      const bottom = edge(values => Math.min(...values)).reverse();
      const line = (looks: readonly Look[]) =>
        looks
          .flatMap((one, i) => {
            const v = gustOf(one);
            return v === null ? [] : [`${f(at(HOURS[i]!))} ${f(y(v))}`];
          })
          .join('L');
      return (
        sign(
          'sock',
          0,
          low,
          outlook
            ? 'Wind on launch in each forecast. No gusts this far ahead. Dotted: your gust limit'
            : 'Gusts in each forecast. Dotted: your limit'
        ) +
        (top.length ? `<path d="M${[...top, ...bottom].join('L')}Z" fill="${BAR_STRONG}" fill-opacity=".25"/>` : '') +
        limitLine(y(S.limits.gust), w) +
        told
          .map(
            ({ run, looks }, n) =>
              `<path d="M${line(looks)}" stroke="${BAR_STRONG}" stroke-width="${run.model === used ? 3.2 : 1.7}"${dash(n)} ${LINE}/>`
          )
          .join('')
      );
    },
    each(
      15,
      one => {
        const v = gustOf(one);
        return v === null ? '?' : format.wind(v);
      },
      one => (gustOf(one) ?? 0) > S.limits.gust
    )
  );

  /* at the orange line every forecast says its own number, with its grid in front of it */
  function each(y: number, say: (look: Look) => string, over?: (look: Look) => boolean): string {
    let { x } = now;
    return told
      .map(({ run, looks }) => {
        const one = looks[now.i]!;
        const words = say(one);
        const style = { tag: String(run.gridKm), ...(over?.(one) ? { verdict: 'care' as const } : {}) };
        const wide = pillWidth(words, style);
        const out = now.side > 0 && x + wide > right ? '' : pill(x, y, now.side, words, style);
        x += now.side * (wide + 3);
        return out;
      })
      .join('');
  }
  return (
    <>
      <div class="rows">
        {all.map(({ run, looks }) => (
          <HourRow
            key={run.model}
            label={run.gridKm}
            w={w}
            h={28}
            act={`model:${run.model}`}
            state={run.model === used ? 'open' : 'dim'}
            signs
            bars={
              looks.some(({ facts }) => facts)
                ? launchBars(spot, day, { model: run.model })
                : { state: 'blank', why: 'outside' }
            }
            name={`${run.name}, ${run.gridKm} km grid${looks.some(({ facts }) => facts) ? '' : ', does not reach this day'}`}
          />
        ))}
      </div>
      <Svg of={lift} />
      <Svg of={gusts} />
    </>
  );
}

/** Runs back from the newest that are laid beside it. */
const BACK = [0, 1, 2, 3, 4] as const;
const HOUR_MS = 3_600_000;
export function RunsPage({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  const day = dayOf(S.t);
  const high = 86;
  const format = U();
  const weeks = BACK.map(before => ({ before, week: valueOf(feed().week(spot, { model: S.model, before })) }));
  const newest = weeks[0]!.week?.run(day)?.cycle ?? null;
  const runs = weeks.map(({ before, week }) => {
    const run = week?.run(day) ?? null;
    const age = run && newest !== null ? Math.round((newest - run.cycle) / HOUR_MS) : null;
    return {
      before,
      run,
      age,
      aloft: run ? (look(spot, S.t, { model: S.model, before }).facts?.aloft?.speed ?? null) : null
    };
  });
  const seen = runs.filter(
    (one): one is typeof one & { age: number; aloft: number } => one.age !== null && one.aloft !== null
  );
  const most = Math.max(11, ...seen.map(one => one.aloft)) * 1.15;
  const oldest = Math.max(12, ...seen.map(one => one.age));
  const x = (age: number) => w - EDGE - 26 - (age / oldest) * (w - GUTTER - EDGE - 60);
  const y = (v: number) => high - 22 - (v / most) * (high - 40);
  const wind = chart(
    w,
    high,
    'Wind above launch in each run',
    () =>
      sign('wind', 0, high - 6, `Wind ${format.rise(750)} above launch, in each run`) +
      (seen.length > 1
        ? `<path d="M${seen.map(one => `${f(x(one.age))} ${f(y(one.aloft))}`).join('L')}" fill="none" stroke="${BAR_STRONG}" stroke-width="2.600"/>`
        : seen.length
          ? ''
          : blankAt('runs-wind', GUTTER, 6, w - GUTTER - EDGE, high - 12)) +
      seen
        .map(
          ({ age, aloft }) =>
            `<circle cx="${f(x(age))}" cy="${f(y(aloft))}" r="${age ? 4 : 6}" fill="${age ? PAPER : INK}" stroke="${INK}" stroke-width="2.200"/>${text(x(age), y(aloft) - 10, format.wind(aloft), { align: 'middle', size: 14, weight: 760, color: INK })}${text(x(age), high - 5, age ? `−${age}` : '0', { align: 'middle', color: SOFT })}`
        )
        .join(''),
    '',
    true
  );
  return (
    <>
      <div class="rows">
        {runs.map(({ before, run, age }) => (
          <HourRow
            key={before}
            label={before ? <b>{age === null ? '−' : `−${age}`}</b> : <Icon id="check" size={18} weight={3} />}
            w={w}
            signs
            state={before ? undefined : 'open'}
            blank="history"
            bars={
              run
                ? launchBars(spot, day, { model: S.model, before })
                : { state: 'blank', why: 'unserved', gap: 'archive' }
            }
            name={
              before
                ? run
                  ? `The run from ${age} hours earlier`
                  : 'An older run'
                : `Newest run${run ? `, ${format.clock(feed().clock(spot).t(run.cycle))}` : ''}`
            }
          />
        ))}
      </div>
      <Svg of={wind} />
    </>
  );
}
