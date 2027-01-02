/** Adds map and download issues to the forecast status. */
import { valueOf } from '@av/feed';
import {
  clockNow,
  dayOf,
  dayText,
  extentAt,
  feed,
  forecastPlace,
  hourOf,
  isOnline,
  msOf,
  S,
  shownLayer,
  type Overlay
} from '@av/state';
import { forecastStatus, type Status } from '../parts/forecast-status.ts';
import { keepsPacks } from '@av/state/store';
import type { IconName } from '@av/tokens/icons';
import { layerReading } from '../map/fields.ts';
import { isScreenLoading } from '../map/loading.ts';
import { drawnOverlays, OVERLAY_INFO, overlayLack } from '../map/overlays.ts';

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
    if (reading.why === 'preparing') return { icon: 'clock', from: 'XC', label: 'Preparing XC for this run' };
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
  const { lack: zone } = clockNow();
  const waits = zone?.state === 'loading' || isScreenLoading();
  const extent = at && extentAt(at);
  const end = mapOver(extent?.mapUntil);
  const { problems, run } = forecastStatus(at, end, extent);
  const xc = run && xcStatus();
  if (xc) problems.push(xc);
  /* last: offline, every area stops */
  const areas = isOnline() && areasStatus();
  if (areas) problems.push(areas);
  return { waits, problems, lost: lostOverlays(!!end) };
}
