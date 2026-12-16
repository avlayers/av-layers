import { hasPacks } from './pack-flag';
import { installedApp } from './pack-shell';

/** Watch an existing offline shell at startup. Defer new registrations until the first forecast. */
export async function registerWorkerWhenPresented(whenReady: () => Promise<void>): Promise<void> {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  try {
    // A browser tab can share the installed app's worker without holding a pack.
    if (navigator.serviceWorker.controller) {
      const { watchController } = await import('./worker-control');
      await watchController();
    }
    if (hasPacks() || installedApp()) {
      await whenReady();
      const { ensureWorker } = await import('./worker-control');
      await ensureWorker();
    }
  } catch (error) { console.error('Service worker registration failed', error); }
}
