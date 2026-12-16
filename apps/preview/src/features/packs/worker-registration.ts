import { meteredNetwork } from '../../platform/network';
import { hasPacks } from './pack-flag';
import { installedApp } from './pack-shell';

/**
 * Registers the worker after the first forecast. Pack holders and the installed app adopt each update as it lands
 * (`ensureWorker`). A browser tab fetches each update after its first forecast and leaves it waiting until a navigation
 * finds no window on the old worker; a first install waits for an open off a metered link.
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
    await whenReady();
    if (navigator.serviceWorker.controller) {
      // Fetches the next deploy now, after the forecast; the browser's own check can wait until the page closes.
      await (await navigator.serviceWorker.getRegistration())?.update().catch(() => {});
      return;
    }
    if (meteredNetwork()) return;
    const { switchedOff } = await import('./worker-control');
    if (!(await switchedOff())) await navigator.serviceWorker.register('/sw.js');
  } catch (error) { console.error('Service worker registration failed', error); }
}
