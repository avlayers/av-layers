/** Did a day turn since the forecast before? Worked out in quiet moments, a day at a time. */
import type { Spot } from '@av/pilot';
import type { Bar, Bars } from './bar.ts';
import { launchBars, type Hours } from './bars.ts';
import { S } from './state.ts';
import { DAYS } from './time.ts';
import { chosen, clockNow, limitsKey } from './world.ts';

/** 1 better than in the forecast before, −1 worse, 0 the same or not known. */
export type Turn = -1 | 0 | 1;
/** Hours to fly gained or lost that are worth a mark. */
const WORTH = 3;
/** The first day waits until the screen stands; the next ones follow with room for a frame between them, ms. */
const QUIET_MS = 420;
const BETWEEN_MS = 14;
const MOST = 200;

interface Job {
  readonly key: string;
  readonly spot: Spot;
  readonly day: number;
}
const turns = new Map<string, Turn>();
const jobs: Job[] = [];
let tell: () => void = () => {};
export const onTurned = (listener: () => void): void => {
  tell = listener;
};

const WEIGHT: Readonly<Record<Bar['verdict'], number>> = { ok: 1, care: 0.5, no: 0, unknown: 0 };
const flyable = (bars: Bars): number => bars.reduce((sum, { verdict }) => sum + WEIGHT[verdict], 0);
function work(): void {
  const job = jobs.shift();
  if (!job) return;
  const before = launchBars(job.spot, job.day, { ...chosen(), before: 1 });
  if (before.some(({ verdict }) => verdict !== 'unknown')) {
    const change = flyable(launchBars(job.spot, job.day)) - flyable(before);
    if (turns.size > MOST) turns.clear();
    turns.set(job.key, Math.abs(change) < WORTH ? 0 : (Math.sign(change) as Turn));
    tell();
  }
  if (jobs.length) setTimeout(work, BETWEEN_MS);
}
/** Only for one launch: for a whole view no server has it. */
export function turned(what: Hours, day: number): Turn {
  const spot = S.site;
  if (!spot || (what === 'main' && S.pane !== 'launch') || day < 0 || day >= DAYS) return 0;
  const key = [spot.id, day, S.model, limitsKey(), clockNow().date(0)].join();
  const known = turns.get(key);
  if (known === undefined && !jobs.some(job => job.key === key)) {
    jobs.push({ key, spot, day });
    if (jobs.length === 1) setTimeout(work, S.still ? 0 : QUIET_MS);
  }
  return known ?? 0;
}
