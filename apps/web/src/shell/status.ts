/** The status of the data on screen: saved, missing, from a substitute model, or outdated. */
import { lackOf, valueOf, type Reading, type Run } from '@av/feed';
import { REASONS } from '@av/pilot';
import { HOUR_MS } from '@av/air/math';
import {
  clockNow,
  dayOf,
  dayText,
  extentAt,
  feed,
  forecastPlace,
  fullHour,
  hourOf,
  isOnline,
  momentText,
  msOf,
  nowT,
  S,
  shownLayer,
  weekOf,
  type Command,
  type Overlay
} from '@av/state';
import { keepsPacks } from '@av/state/store';
import type { IconName } from '@av/tokens/icons';
import { layerReading } from '../map/fields.ts';
import { isScreenLoading } from '../map/loading.ts';
import { drawnOverlays, OVERLAY_INFO, overlayLack } from '../map/overlays.ts';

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
function offline(at: ReturnType<typeof forecastPlace>, current: Run | null | undefined): Status {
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
  const xc = xcStatus();
  if (xc) problems.push(xc);
}
const WRONG_TIMES: Status = {
  icon: 'phone',
  from: '',
  label: 'Time zone not loaded. Times in the time zone of the device'
};
/** After the last map hour, name the final day that has data at the open hour. */
function mapOver(until?: number): Status | null {
  if (until === undefined || msOf(S.t) <= until) return null;
  const last = dayText(dayOf(clockNow().t(until) - hourOf(S.t)));
  return { icon: 'layers', from: `–${last}`, label: `No map after ${last}` };
}

/** Honest XC status when the main forecast is fine: preparing, unavailable offline, failed, or coarse overview. */
function xcStatus(): Status | null {
  if (shownLayer() !== 'xc') return null;
  const reading = layerReading('xc');
  if (reading.state === 'blank') {
    if (reading.preparing) return { icon: 'clock', from: 'XC', label: 'Preparing XC for this run' };
    if (reading.why === 'offline') return { icon: 'nosignal', from: 'XC', label: 'XC unavailable offline' };
    if (reading.why === 'failed') return { icon: 'off', from: 'XC', label: 'XC not loaded' };
    return null;
  }
  if (reading.state === 'ready' && reading.value.approximate && reading.rest?.state === 'blank')
    return { icon: 'off', from: '≈ XC', label: 'Coarse XC' };
  return null;
}

/** A saved area stopped short while nothing downloads, as v1's warning: also without a worker or once its run ran out, so an expired area shows it until the 4 s check starts its update. Read on a device that keeps areas only, so no other page loads their engine. */
function areasStatus(): Status | null {
  if (!keepsPacks()) return null;
  const areas = valueOf(feed().areas());
  if (!areas || areas.busy || !areas.list.some(({ status }) => status === 'stopped')) return null;
  return { icon: 'off', from: 'Area', label: 'Saved area stopped', act: 'area-retry', action: 'Download again' };
}

export interface Lost {
  readonly id: Overlay;
  readonly icon: IconName;
  readonly name: string;
  readonly hint?: string | undefined;
}
/** The overlays that are not on the map, although they are on. After the last map hour only airspace can be one. */
function lostOverlays(isMapOver: boolean): readonly Lost[] {
  return drawnOverlays().flatMap((id): readonly Lost[] => {
    const lack = overlayLack(id);
    const { icon, name, hint } = OVERLAY_INFO[id];
    if (lack?.state !== 'blank' || lack.gap === 'map-days' || (isMapOver && id !== 'airspace')) return [];
    return [{ id, icon, name: name.toLowerCase(), hint: lack.why === 'outside' ? hint : undefined }];
  });
}
interface DataStatus {
  /** The forecast is loading. */
  readonly waits: boolean;
  readonly problems: readonly Status[];
  readonly lost: readonly Lost[];
}
export function statusNow(): DataStatus {
  const at = forecastPlace();
  const reading = at && weekOf(at);
  const { lack: zone } = clockNow();
  const waits = zone?.state === 'loading' || isScreenLoading();
  const extent = at && extentAt(at);
  const end = mapOver(extent?.mapUntil);
  const problems: Status[] = [];
  const week = reading && valueOf(reading);
  const run = week?.run(fullHour(S.t));
  const lack = reading && lackOf(reading);
  if (zone?.state === 'blank') problems.push(WRONG_TIMES);
  if (!isOnline()) problems.push(offline(at, run));
  else if (!run) {
    const missing = at && noForecast(extent, lack, lack ? undefined : week?.start);
    if (missing) problems.push(missing);
  }
  if (run) checkRun(problems, run, lack, end);
  /* last: offline, every area stops */
  const areas = isOnline() && areasStatus();
  if (areas) problems.push(areas);
  return { waits, problems, lost: lostOverlays(!!end) };
}
