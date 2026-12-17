import { signal, type ReadonlySignal } from '@preact/signals';
import { constrainedNetwork, type Connection } from './connection';

const onlineState = signal(typeof navigator === 'undefined' ? true : navigator.onLine !== false);
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { onlineState.value = true; });
  window.addEventListener('offline', () => { onlineState.value = false; });
}

/** Whether the browser reports network connectivity; updates on `online` and `offline` events. */
export const online: ReadonlySignal<boolean> = onlineState;

/** True when Save-Data, 2G, or a cellular link is reported. An unreported link type counts as unmetered. */
export function meteredNetwork(nav: Navigator | undefined = globalThis.navigator): boolean {
  return constrainedNetwork(nav) || (nav as (Navigator & { connection?: Connection }) | undefined)?.connection?.type === 'cellular';
}

export type SyncPolicy = 'manual' | 'wifi' | 'any';

/** True when the browser reports a known network link type (`navigator.connection.type`), so Wi-Fi can be detected. */
export function canDetectWifi(nav: Navigator | undefined = globalThis.navigator): boolean {
  const type = (nav as (Navigator & { connection?: Connection }) | undefined)?.connection?.type;
  return typeof type === 'string' && type !== '' && type !== 'unknown';
}

/** Automatic downloads require a positive match. A fast connection can still be cellular. */
export function autoDownload(policy: SyncPolicy, nav: Navigator | undefined = globalThis.navigator): boolean {
  if (policy === 'manual' || nav?.onLine === false || constrainedNetwork(nav)) return false;
  return policy === 'any' || (nav as (Navigator & { connection?: Connection }) | undefined)?.connection?.type === 'wifi';
}

/** Subscribes to `navigator.connection` `change` events; returns an unsubscribe function. */
export function onNetworkChange(listener: () => void, nav: Navigator | undefined = globalThis.navigator): () => void {
  const connection = (nav as (Navigator & { connection?: Connection }) | undefined)?.connection;
  if (typeof connection?.addEventListener !== 'function') return () => {};
  connection.addEventListener('change', listener);
  return () => { connection.removeEventListener?.('change', listener); };
}
