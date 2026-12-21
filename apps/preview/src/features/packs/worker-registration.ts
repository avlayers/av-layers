import { meteredNetwork } from '../../platform/network';
import { hasPacks } from './pack-flag';
import { installedApp } from './pack-shell';

/** Check for a waiting release before map startup consumes the reload window. */
export async function observeWorker(): Promise<void> {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  try {
    if (!navigator.serviceWorker.controller) return;
    if (hasPacks() || installedApp()) await (await import('./worker-control')).watchController();
    else if ((performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload') {
      await (await import('./worker-control')).adoptOnReload();
    }
  } catch (error) { console.error('Service worker observation failed', error); }
}

/** Register after the first forecast. An ordinary browser tab waits for Wi-Fi without Save-Data or 2G. */
export async function registerWorkerWhenPresented(whenReady: () => Promise<void>): Promise<void> {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  try {
    if (hasPacks() || installedApp()) {
      await whenReady();
      const { ensureWorker } = await import('./worker-control');
      await ensureWorker();
      return;
    }
    if (navigator.serviceWorker.controller) return;
    await whenReady();
    if (meteredNetwork()) return;
    const { switchedOff } = await import('./worker-control');
    if (!(await switchedOff())) await navigator.serviceWorker.register('/sw.js');
  } catch (error) { console.error('Service worker registration failed', error); }
}
