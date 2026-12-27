/** The trend of a day: better or worse than in the previous model run. Calculated in the background, one day at a time. */
import { lackOf, type Choice, type Reading } from '@av/feed';
import type { Spot } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import type { Bar } from './bar.ts';
import { launchBars, type BarId } from './bars.ts';
import { clockNow } from './clock.ts';
import { runAt, weekOf } from './forecast.ts';
import { limitsKey } from './limits.ts';
import { isSavingData } from './net.ts';
import { S, usedPane } from './state.ts';
import { DAYS, firstHour, lastHour, noonOf } from './time.ts';

/** 1 better, −1 worse, 0 the same or not known. */
export type Trend = -1 | 0 | 1;
/** Least change that counts, in flyable hours. */
export const MIN_CHANGE = 3;
/** Delay of the first day, and between two days, ms. */
const FIRST_MS = 420;
const NEXT_MS = 14;

interface Job {
  readonly key: string;
  readonly spot: Spot;
  readonly day: number;
  /** The model of the newest forecast on that day. */
  readonly model: string;
}
const trends = new Cache<string, Trend>(100);
const jobs: Job[] = [];
let onChange: () => void = () => {};
export const onTrend = (listener: () => void): void => {
  onChange = listener;
};

const WEIGHT: Readonly<Record<Bar['verdict'], number>> = { ok: 1, care: 0.5, no: 0, unknown: 0 };
const isTemporary = (lack: Reading<never> | null): boolean =>
  lack?.state === 'blank' && (lack.why === 'failed' || lack.why === 'offline');
/** The change in flyable hours, for hours that both runs have. Null while one of them is loading or has failed, or if another place is open. */
function changeOn({ spot, day, model }: Job): number | null {
  if (spot.id !== S.site?.id) return null;
  /* sets the daylight hours of the open place, which have to be the same for both runs */
  clockNow();
  const earlier = { model, before: 1 };
  const now = launchBars(spot, day);
  const before = launchBars(spot, day, earlier);
  if ([...now, ...before].some(({ soon }) => soon) || isTemporary(lackOf(weekOf(spot, earlier)))) return null;
  return now.reduce((sum, { verdict }, i) => {
    const old = before[i]!.verdict;
    return verdict === 'unknown' || old === 'unknown' ? sum : sum + WEIGHT[verdict] - WEIGHT[old];
  }, 0);
}
function work(): void {
  const job = jobs.shift();
  if (!job) return;
  /* set first, so an error on one day does not stop the others */
  if (jobs.length) setTimeout(work, NEXT_MS);
  const change = changeOn(job);
  if (change === null) return;
  trends.put(job.key, Math.abs(change) < MIN_CHANGE ? 0 : (Math.sign(change) as Trend));
  onChange();
}
/** The trend of the open launch. The API has no earlier runs for a whole view. */
export function trendOf(what: BarId, day: number): Trend {
  const spot = S.site;
  if (!spot || (what === 'main' && usedPane(S) !== 'launch') || day < 0 || day >= DAYS || isSavingData()) return 0;
  const run = runAt(spot, noonOf(day));
  if (!run) return 0;
  const key = [
    spot.id,
    clockNow().date(day),
    S.model,
    run.model,
    run.cycle,
    limitsKey(),
    firstHour(),
    lastHour()
  ].join();
  const known = trends.get(key);
  if (known !== undefined) return known;
  /* loads after the newest forecast, and is read in every draw, so the feed knows that it is needed */
  const isLoading = (choice?: Choice): boolean => lackOf(weekOf(spot, choice))?.state === 'loading';
  if (isLoading() || isLoading({ model: run.model, before: 1 })) return 0;
  if (!jobs.some(job => job.key === key)) {
    jobs.push({ key, spot, day, model: run.model });
    if (jobs.length === 1) setTimeout(work, S.still ? 0 : FIRST_MS);
  }
  return 0;
}
