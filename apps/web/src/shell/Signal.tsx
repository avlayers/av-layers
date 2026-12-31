/** Status chip over the map: offline, saved data, failed requests, a substitute model, or an outdated run. */
import { lackOf, valueOf, type Reading, type Run } from '@av/feed';
import { REASONS } from '@av/pilot';
import { HOUR_MS } from '@av/air/math';
import type { IconName } from '@av/tokens/icons';
import { Icon, Loading } from '@av/ui';
import { forecastPlace } from '../core/bars.ts';
import { clockNow, dayText, fullHour, momentText, msOf, nowT } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { extentAt, weekOf } from '../core/forecast.ts';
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
const ageText = ({ forced }: Run): string => `${Math.max(0, Math.round((msOf(nowT()) - forced) / HOUR_MS))} h`;
function offline(run: Run | null | undefined): Status {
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
/** What is wrong with the run of this time. */
function doubt(run: Run, lack: Reading<never> | null): Status | null {
  const { name } = run;
  const made = momentText(run.forced);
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
  const hints = lost.map(item => item.hint);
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
  const reading = at && weekOf(at);
  const { lack: zone } = clockNow();
  const waits = zone?.state === 'loading' || isScreenLoading();
  const extent = at && extentAt(at);
  const end = mapOver(extent?.mapUntil);
  function statusOf(): Status | null {
    if (zone?.state === 'blank') return WRONG_TIMES;
    const week = reading && valueOf(reading);
    const run = week?.run(fullHour(S.t));
    /* the map can have a forecast that the place does not have */
    if (!feed().online) return offline(run ?? (at && valueOf(feed().runs(at))?.[0]));
    const lack = reading && lackOf(reading);
    if (!run) return at && noForecast(extent, lack, lack ? undefined : week?.start);
    /* the server did not answer in time, although other requests get through */
    if (run.isStored)
      return { icon: 'nosignal', from: ageText(run), label: `Saved forecast from ${momentText(run.forced)}` };
    return end ?? doubt(run, lack) ?? xcStatus();
  }
  return (
    <>
      {waits && <Loading label="Loading the forecast" />}
      <Chip of={statusOf() ?? FINE} lost={lostOverlays(!!end)} />
    </>
  );
}
