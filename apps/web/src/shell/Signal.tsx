/** Status chip over the map: offline, saved data, failed requests, a substitute model, or an outdated run. */
import { lackOf, valueOf, type Reading, type Run } from '@av/feed';
import { REASONS, type LatLon } from '@av/pilot';
import { HOUR_MS } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { Icon, Loading } from '@av/ui';
import { forecastPlace } from '../core/bars.ts';
import { clockNow, dayText, momentText, msOf, nowT } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { extentAt, runAt, weekOf } from '../core/forecast.ts';
import { S, shownLayer } from '../core/state.ts';
import { dayOf, hourOf } from '../core/time.ts';
import { layerReading } from '../map/fields.ts';
import { isScreenLoading } from '../map/loading.ts';
import { drawnOverlays, OVERLAY_INFO, overlayLack } from '../map/overlays.ts';

interface Status {
  readonly icon: IconName;
  /** Source of the data on screen: a model, or its run. */
  readonly from: string;
  readonly label: string;
  /** Command and its name. By default it says what is wrong and loads again. */
  readonly act?: string;
  readonly action?: string;
}
/** The age of a run: `22 h`. A time would read as that of the map. */
const ageText = ({ cycle }: Run): string => `${Math.round((msOf(nowT()) - cycle) / HOUR_MS)} h`;
function offline(run: Run | null | undefined): Status {
  const { icon, name } = REASONS.offline;
  return run
    ? { icon, from: ageText(run), label: `${name}. Forecast from ${momentText(run.cycle)}` }
    : { icon, from: '', label: name };
}
/** The time is before the first hour of the forecasts, or after their last one. */
const outOf = (what: 'starts' | 'ends', ms: number): Status => ({
  icon: 'clock',
  from: what === 'ends' ? `–${momentText(ms)}` : `${momentText(ms)}–`,
  label: `Forecast ${what} ${momentText(ms)}`,
  act: 'now',
  action: 'Now'
});
/** Why a place has no forecast at this time. */
function noForecast(at: LatLon, lack: Reading<never> | null): Status | null {
  if (lack?.state === 'loading') return null;
  if (lack?.state === 'blank' && lack.why === 'outside')
    return { icon: 'globe', from: '', label: 'No forecast for this area' };
  const extent = extentAt(at);
  const ms = clockNow().ms(S.t);
  if (extent && ms < extent.start) return outOf('starts', extent.start);
  if (extent && ms > extent.end) return outOf('ends', extent.end);
  return lack && { icon: 'off', from: '', label: 'Forecast not loaded' };
}
/** What is wrong with the run of this time. */
function doubt(run: Run, lack: Reading<never> | null): Status | null {
  const { name } = run;
  const made = momentText(run.cycle);
  if (lack?.state === 'blank')
    return { icon: 'off', from: name, label: `Part of the forecast missing. Showing ${name}` };
  if (S.model && run.model !== S.model) {
    const label = `Selected model has no forecast here at this time. Showing ${name}`;
    return { icon: 'models', from: name, label, act: 'model:', action: 'Best model' };
  }
  const from = ageText(run);
  if (run.isBehind) return { icon: 'off', from, label: `Newer forecast not loaded. Showing ${made}` };
  return run.late ? { icon: 'clock', from, label: `New forecast late. Showing ${made}` } : null;
}
const WRONG_TIMES: Status = {
  icon: 'phone',
  from: '',
  label: 'Time zone not loaded. Times in the time zone of the device'
};
/** After the last hour with map data: the last day that has it at the open hour. Null before that. */
function lastMapDay(at: LatLon): number | null {
  const until = extentAt(at)?.mapUntil;
  return until === undefined || clockNow().ms(S.t) <= until ? null : dayOf(clockNow().t(until) - hourOf(S.t));
}
/** It only says so: a tap that changed the day would take the pilot from the day that was asked for. */
const mapOver = (day: number): Status => ({
  icon: 'layers',
  from: `–${dayText(day)}`,
  label: `No map after ${dayText(day)}`
});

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
    return { icon: 'off', from: '≈ XC', label: 'Showing coarse XC overview' };
  return null;
}

/** What is wrong with the forecast of the place; null if nothing is. */
function statusOf(at: LatLon | null, lack: Reading<never> | null, zone: Reading<never> | null): Status | null {
  if (zone?.state === 'blank') return WRONG_TIMES;
  const run = at && runAt(at, S.t);
  /* the map can have a forecast that the place does not have */
  if (!feed().online) return offline(run ?? (at && valueOf(feed().runs(at))?.[0]));
  if (!at || !run) return at && noForecast(at, lack);
  /* the server did not answer in time, although other requests get through */
  if (run.isStored)
    return { icon: 'nosignal', from: ageText(run), label: `Saved forecast from ${momentText(run.cycle)}` };
  const lastDay = lastMapDay(at);
  return (lastDay === null ? doubt(run, lack) : mapOver(lastDay)) ?? xcStatus();
}
interface Lost {
  readonly icon: IconName;
  readonly name: string;
  readonly hint?: string | undefined;
}
/** The overlays that are not on the map, although they are on. After the last map hour only airspace can be one. Without a signal nothing new is. */
function lostOverlays(isMapOver: boolean): readonly Lost[] {
  if (!feed().online) return [];
  return drawnOverlays().flatMap((id): readonly Lost[] => {
    const lack = overlayLack(id);
    const { icon, name, hint } = OVERLAY_INFO[id];
    if (lack?.state !== 'blank' || lack.gap === 'map-days' || (isMapOver && id !== 'airspace')) return [];
    return [{ icon, name: name.toLowerCase(), hint: lack.why === 'outside' ? hint : undefined }];
  });
}
/** Steps closer, for an overlay that a view of this size does not have. */
const CLOSER = 'zoom:3';
interface ChipProps {
  readonly of: Status;
  readonly lost: readonly Lost[];
}
function Chip({ of: { icon, from, label, act, action = 'Retry' }, lost }: ChipProps) {
  if (!label && !lost.length) return null;
  const names = lost.flatMap(({ name, hint }) => (hint ? [] : [name]));
  const hints = lost.flatMap(({ hint }) => hint ?? []);
  const isHint = !label && !names.length;
  const missing = names.length ? `Missing on the map: ${names.join(', ')}` : '';
  const wrong = [label, missing, ...hints].filter(Boolean).join('. ');
  return (
    <div class="signal" role="status" data-late={icon === 'clock' ? '' : undefined}>
      <button
        data-act={isHint ? CLOSER : (act ?? `retry:${wrong}`)}
        aria-label={isHint ? wrong : `${wrong}. ${action}`}
      >
        <Icon id={isHint ? 'plus' : icon} size="sm" />
        {from}
        {lost.map(overlay => (
          <Icon key={overlay.name} id={overlay.icon} size="sm" />
        ))}
      </button>
    </div>
  );
}
/** Only layers of the map can be missing. */
const FINE: Status = { icon: 'off', from: '', label: '' };
export function Signal() {
  const at = forecastPlace();
  const lack = at && lackOf(weekOf(at));
  const { lack: zone } = clockNow();
  const waits = zone?.state === 'loading' || isScreenLoading();
  const isMapOver = at !== null && lastMapDay(at) !== null;
  return (
    <>
      {waits && <Loading label="Loading the forecast" />}
      <Chip of={statusOf(at, lack, zone ?? null) ?? FINE} lost={lostOverlays(isMapOver)} />
    </>
  );
}
