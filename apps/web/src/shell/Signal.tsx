/** Status chip over the map: offline, saved data, failed requests, a substitute model, or an outdated run. */
import { lackOf, valueOf, type Reading, type Run } from '@av/feed';
import type { IconName } from '@av/tokens/icons';
import { Icon, Loading } from '@av/ui';
import { forecastPlace } from '../core/bars.ts';
import { clockNow, momentText } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { runAt, weekOf } from '../core/forecast.ts';
import { OVERLAYS, S } from '../core/state.ts';
import { layerReading } from '../map/fields.ts';
import { shownLayer } from '../map/layers.ts';
import { missingOverlays, OVERLAY_INFO, overlayLack } from '../map/overlays.ts';

interface Status {
  readonly icon: IconName;
  /** Source of the data on screen: a model, or the time of its run. */
  readonly from: string;
  readonly label: string;
  /** Command and its name; retries by default. */
  readonly act?: string;
  readonly action?: string;
}
const madeAt = (run: Run | null | undefined): string => (run ? momentText(run.cycle) : '');
function offline(run: Run | null | undefined): Status {
  const made = madeAt(run);
  return { icon: 'nosignal', from: made, label: made ? `Offline. Forecast from ${made}` : 'Offline' };
}
function online(lack: Reading<never> | null, run: Run | null): Status | null {
  const made = madeAt(run);
  const name = run?.name ?? '';
  /* the server did not answer in time, although other requests get through */
  if (run?.isStored) return { icon: 'nosignal', from: made, label: `Saved forecast from ${made}` };
  if (lack?.state === 'blank' && lack.why === 'outside')
    return { icon: 'globe', from: '', label: 'No forecast for this area' };
  if (lack?.state === 'blank')
    return {
      icon: 'off',
      from: name,
      label: name ? `Part of the forecast missing. Showing ${name}` : 'Forecast not loaded'
    };
  if (S.model && run && run.model !== S.model) {
    const label = `Chosen model not available here. Showing ${name}`;
    return { icon: 'models', from: name, label, act: `model:${S.model}`, action: 'Use the best model' };
  }
  return run?.late ? { icon: 'clock', from: made, label: `New forecast late. Showing ${made}` } : null;
}
const WRONG_TIMES: Status = { icon: 'clock', from: 'Phone time', label: 'Time zone not loaded. Times of this phone' };
const isWaiting = (lack: Reading<never> | null | undefined): boolean => lack?.state === 'loading';
function isMapLoading(): boolean {
  const layer = shownLayer();
  return (
    (layer !== null && isWaiting(lackOf(layerReading(layer)))) ||
    OVERLAYS.some(id => S.map[id] && isWaiting(overlayLack(id)))
  );
}

export function Signal() {
  const at = forecastPlace();
  const lack = at && lackOf(weekOf(at));
  const run = at && runAt(at, S.t);
  const { lack: zone } = clockNow();
  /* the map can have a forecast that the place does not have */
  const usual = feed().online ? online(lack, run) : offline(run ?? (at && valueOf(feed().runs(at))?.[0]));
  const status = zone?.state === 'blank' ? WRONG_TIMES : usual;
  const missing = missingOverlays().map(id => OVERLAY_INFO[id]);
  const lost = missing.length ? `Missing on the map: ${missing.map(({ name }) => name.toLowerCase()).join(', ')}` : '';
  const { icon = 'off', from = '', label = '', act = 'retry', action = 'Try again' } = status ?? {};
  return (
    <>
      {(!at || isWaiting(zone) || isWaiting(lack) || isMapLoading()) && <Loading label="Loading the forecast" />}
      {(status || lost) && (
        <div class="signal" role="status" data-late={icon === 'clock' ? '' : undefined}>
          <button data-act={act} aria-label={[label, lost, action].filter(Boolean).join('. ')}>
            <Icon id={icon} size="sm" />
            {from}
            {missing.map(overlay => (
              <Icon key={overlay.name} id={overlay.icon} size="sm" />
            ))}
          </button>
        </div>
      )}
    </>
  );
}
