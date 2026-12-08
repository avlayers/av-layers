import { signal, type ReadonlySignal } from '@preact/signals';

type Connection = { saveData?: boolean; effectiveType?: string };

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
