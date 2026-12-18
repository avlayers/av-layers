import { meteredNetwork } from '../../platform/network';
import { hasPacks } from './pack-flag';
import { installedApp } from './pack-shell';

/**
 * Registers the worker after the first forecast. Pack holders and the installed app adopt each update as it lands
 * (`ensureWorker`). A browser tab leaves each update waiting until a navigation finds no window on the old worker, or
 * the pilot reloads; a first install waits for an open on Wi-Fi without Save-Data or 2G.
 */
export async function registerWorkerWhenPresented(whenReady: () => Promise<void>): Promise<void> {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  try {
    if (hasPacks() || installedApp()) {
      // An update already waiting takes over at open.
      if (navigator.serviceWorker.controller) {
        const { watchController } = await import('./worker-control');
        await watchController();
      }
      await whenReady();
      const { ensureWorker } = await import('./worker-control');
      await ensureWorker();
      return;
    }
    if (navigator.serviceWorker.controller) {
      // Only the pilot's own reload; any other open leaves the update for the next fresh one.
      if ((performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload') await (await import('./worker-control')).adoptOnReload();
      return;
    }
    await whenReady();
    if (meteredNetwork()) return;
    const { switchedOff } = await import('./worker-control');
    if (!(await switchedOff())) await navigator.serviceWorker.register('/sw.js');
  } catch (error) { console.error('Service worker registration failed', error); }
}
