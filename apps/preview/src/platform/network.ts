import { signal, type ReadonlySignal } from '@preact/signals';
import { constrainedNetwork, offWifi, type Connection } from './connection';

const onlineState = signal(typeof navigator === 'undefined' ? true : navigator.onLine !== false);
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { onlineState.value = true; });
  window.addEventListener('offline', () => { onlineState.value = false; });
}

/** Whether the browser reports network connectivity; updates on `online` and `offline` events. */
export const online: ReadonlySignal<boolean> = onlineState;

/** True unless the browser reports a Wi-Fi link without Save-Data or 2G; an unreported link type counts as metered. */
export function meteredNetwork(nav: Navigator | undefined = globalThis.navigator): boolean {
  return constrainedNetwork(nav) || offWifi(nav);
}

/** True when the browser reports a known network link type (`navigator.connection.type`), so Wi-Fi can be detected. */
export function canDetectWifi(nav: Navigator | undefined = globalThis.navigator): boolean {
  const type = (nav as (Navigator & { connection?: Connection }) | undefined)?.connection?.type;
  return typeof type === 'string' && type !== '' && type !== 'unknown';
}

/** Subscribes to `navigator.connection` `change` events; returns an unsubscribe function. */
export function onNetworkChange(listener: () => void, nav: Navigator | undefined = globalThis.navigator): () => void {
  const connection = (nav as (Navigator & { connection?: Connection }) | undefined)?.connection;
  if (typeof connection?.addEventListener !== 'function') return () => {};
  connection.addEventListener('change', listener);
  return () => { connection.removeEventListener?.('change', listener); };
}
