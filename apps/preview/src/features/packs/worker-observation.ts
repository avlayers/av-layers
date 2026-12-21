import { hasPacks, withoutPackWorker } from './pack-flag';
import { installedApp } from './pack-shell';

/** Check for a waiting release before map startup consumes the reload window. */
export async function observeWorker(): Promise<void> {
  if (!import.meta.env.PROD || withoutPackWorker()) return;
  try {
    if (hasPacks() || installedApp()) await (await import('./worker-control')).watchController();
    else if ((performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload') {
      await (await import('./worker-control')).adoptOnReload();
    }
  } catch (error) { console.error('Service worker observation failed', error); }
}
