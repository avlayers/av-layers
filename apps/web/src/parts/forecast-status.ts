/** Coverage, source and freshness of the forecast, wherever its verdict appears. */
import { lackOf, valueOf, type Reading, type Run } from '@av/feed';
import { REASONS, type LatLon } from '@av/pilot';
import { HOUR_MS } from '@av/air/math';
import {
  clockNow,
  extentAt,
  feed,
  fullHour,
  isOnline,
  momentText,
  msOf,
  nowT,
  S,
  weekOf,
  type Command
} from '@av/state';
import type { IconName } from '@av/tokens/icons';

export interface Status {
  readonly icon: IconName;
  /** Source of the data on screen: a model, or its run. */
  readonly from: string;
  readonly label: string;
  /** Command and its name. By default it says what is wrong and loads again. */
  readonly act?: Command;
  readonly action?: string;
}
/** The age of a run: `22 h`. A time would read as that of the map. */
const ageText = ({ forced }: Run): string => `${Math.max(0, Math.round((msOf(nowT()) - forced) / HOUR_MS))} h`;
function offline(at: LatLon | null, current: Run | null | undefined): Status {
  const run = current ?? (at && valueOf(feed().runs(at))?.[0]);
  const { icon, name } = REASONS.offline;
  return run
    ? { icon, from: ageText(run), label: `${name}. Forecast from ${momentText(run.forced)}` }
    : { icon, from: '', label: name };
}
/** The time is before the first hour of the forecasts, or after their last one. */
function outOf(what: 'starts' | 'ends', ms: number): Status {
  const time = momentText(ms);
  return {
    icon: 'clock',
    from: what === 'ends' ? `–${time}` : `${time}–`,
    label: `Forecast ${what} ${time}`,
    act: 'now',
    action: 'Now'
  };
}
/** Why a place has no forecast at this time. */
function noForecast(extent: ReturnType<typeof extentAt>, lack: Reading<never> | null, first?: number): Status | null {
  if (lack?.state === 'loading') return null;
  if (lack?.state === 'blank' && lack.why === 'outside')
    return { icon: 'globe', from: '', label: 'No forecast for this area' };
  const ms = msOf(S.t);
  const start = first ?? extent?.start;
  if (start !== undefined && ms < start) return outOf('starts', start);
  if (extent && ms > extent.end) return outOf('ends', extent.end);
  return lack && { icon: 'off', from: '', label: 'Forecast not loaded' };
}
/** Coverage, model choice and age are independent. They can all be wrong for one run. */
function checkRun(problems: Status[], run: Run, lack: Reading<never> | null, end: Status | null): void {
  const { name } = run;
  const made = momentText(run.forced);
  if (isOnline() && run.isStored)
    problems.push({ icon: 'nosignal', from: ageText(run), label: `Saved forecast from ${made}` });
  if (end) problems.push(end);
  if (lack?.state === 'blank')
    problems.push({ icon: 'off', from: name, label: `Part of the forecast missing. Showing ${name}` });
  if (S.model && run.model !== S.model) {
    const label = `Selected model has no forecast here at this time. Showing ${name}`;
    problems.push({ icon: 'models', from: name, label, act: 'model:', action: 'Best model' });
  }
  const from = ageText(run);
  if (run.isBehind) problems.push({ icon: 'off', from, label: `Newer forecast not loaded. Showing ${made}` });
  else if (run.late) problems.push({ icon: 'clock', from, label: `New forecast late. Showing ${made}` });
}
const WRONG_TIMES: Status = {
  icon: 'phone',
  from: '',
  label: 'Time zone not loaded. Times in the time zone of the device'
};

export function forecastStatus(at: LatLon | null, end: Status | null = null, extent?: ReturnType<typeof extentAt>) {
  const reading = at && weekOf(at);
  const { lack: zone } = clockNow();
  const problems: Status[] = [];
  const week = reading && valueOf(reading);
  const run = week?.run(fullHour(S.t));
  const lack = reading && lackOf(reading);
  if (zone?.state === 'blank') problems.push(WRONG_TIMES);
  if (!isOnline()) problems.push(offline(at, run));
  else if (!run) {
    const missing =
      at && noForecast(extent === undefined ? extentAt(at) : extent, lack, lack ? undefined : week?.start);
    if (missing) problems.push(missing);
  }
  if (run) checkRun(problems, run, lack, end);
  return { problems, run };
}
