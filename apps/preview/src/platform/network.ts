import { signal, type ReadonlySignal } from '@preact/signals';
import { deviceAnswered as deviceAnsweredNow, onDeviceAnswered } from './discovery';

type Connection = { saveData?: boolean; effectiveType?: string; type?: string };

const onlineState = signal(typeof navigator === 'undefined' ? true : navigator.onLine !== false);
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { onlineState.value = true; });
  window.addEventListener('offline', () => { onlineState.value = false; });
}

/** Whether the browser reports network connectivity; updates on `online` and `offline` events. */
export const online: ReadonlySignal<boolean> = onlineState;

const deviceAnsweredState = signal(deviceAnsweredNow);
onDeviceAnswered(answered => { deviceAnsweredState.value = answered; });
/** Whether the device, not the API, answered the last forecast discovery request; updates reactively. */
export const deviceAnswered: ReadonlySignal<boolean> = deviceAnsweredState;


/** True when the browser asks for less data: Save-Data, or a 2G connection. */
export function constrainedNetwork(nav: Navigator | undefined = globalThis.navigator): boolean {
  const connection = (nav as (Navigator & { connection?: Connection }) | undefined)?.connection;
  return connection?.saveData === true || connection?.effectiveType === '2g' || connection?.effectiveType === 'slow-2g';
}

/** True on a constrained network or a cellular one, where downloads wait for the pilot. Only Chromium on Android reports cellular. */
export function meteredNetwork(nav: Navigator | undefined = globalThis.navigator): boolean {
  return constrainedNetwork(nav) || (nav as (Navigator & { connection?: Connection }) | undefined)?.connection?.type === 'cellular';
}
