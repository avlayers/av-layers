import { signal, type ReadonlySignal } from '@preact/signals';

type Connection = {
  saveData?: boolean;
  effectiveType?: string;
  type?: string;
  addEventListener?: (type: 'change', listener: () => void) => void;
  removeEventListener?: (type: 'change', listener: () => void) => void;
};

const onlineState = signal(typeof navigator === 'undefined' ? true : navigator.onLine !== false);
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { onlineState.value = true; });
  window.addEventListener('offline', () => { onlineState.value = false; });
}

/** Whether the browser reports network connectivity; updates on `online` and `offline` events. */
export const online: ReadonlySignal<boolean> = onlineState;


/** True when the browser asks for less data: Save-Data, or a 2G connection. */
export function constrainedNetwork(nav: Navigator | undefined = globalThis.navigator): boolean {
  const connection = (nav as (Navigator & { connection?: Connection }) | undefined)?.connection;
  return connection?.saveData === true || connection?.effectiveType === '2g' || connection?.effectiveType === 'slow-2g';
}

/** True when Save-Data, 2G, or a cellular link is reported. An unreported link type counts as unmetered. */
export function meteredNetwork(nav: Navigator | undefined = globalThis.navigator): boolean {
  return constrainedNetwork(nav) || (nav as (Navigator & { connection?: Connection }) | undefined)?.connection?.type === 'cellular';
}

export type SyncPolicy = 'manual' | 'wifi' | 'any';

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
