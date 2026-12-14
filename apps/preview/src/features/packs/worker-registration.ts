import { PRESENTED_WAIT_MS, whenPresented } from '../../platform/trace';
import { hasPacks, installedApp } from './pack-flag';

/**
 * The service worker serves packs and the offline shell, so only a device that holds a pack, or the installed
 * app, runs it: a browser-tab visit without packs has no worker, and pays nothing for one. Registers once the first forecast is on screen,
 * or after `PRESENTED_WAIT_MS`.
 */
export function registerWorkerWhenPresented(whenReady: () => Promise<void> = () => whenPresented(undefined, PRESENTED_WAIT_MS)): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator) || !(hasPacks() || installedApp())) return;
  // Private windows and blocked storage reject registration; the app runs without the worker, and no area shows its check.
  void whenReady().then(() => import('./worker-control')).then(({ ensureWorker }) => ensureWorker())
    .catch((error: unknown) => { console.error('Service worker registration failed', error); });
}
