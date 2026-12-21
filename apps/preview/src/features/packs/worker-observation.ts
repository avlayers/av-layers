import { hasPacks, withoutPackWorker } from './pack-flag';
import { installedApp, SHOWN_MS } from './pack-shell';

/** Hold forecast requests during takeover. True means this document is already reloading. */
export async function observeWorker(): Promise<boolean> {
  if (!import.meta.env.PROD || withoutPackWorker()) return false;
  let timer: ReturnType<typeof setTimeout> | undefined, reply: MessagePort | undefined;
  try {
    const follow = hasPacks() || installedApp();
    if (!follow && (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type !== 'reload') return false;
    return await new Promise<boolean>((resolve, reject) => {
      const resume = () => resolve(false);
      timer = setTimeout(resume, Math.max(0, SHOWN_MS - performance.now()));
      const opening = {
        activate(worker: ServiceWorker) {
          const { port1, port2 } = new MessageChannel();
          reply = port1;
          // A visible peer vetoes takeover. Otherwise controllerchange reloads this page.
          reply.onmessage = resume;
          worker.postMessage('skip-waiting', [port2]);
        },
        reload() { window.location.reload(); resolve(true); }
      };
      void navigator.serviceWorker.getRegistration().then(async registration => {
        if (!registration || (!follow && !registration.waiting)) return;
        const control = await import('./worker-control');
        if (follow) control.watchController(registration, opening);
        else control.adoptOnReload(registration, opening);
      }).then(() => { if (!reply) resume(); }, reject);
    });
  } catch (error) { console.error('Service worker observation failed', error); return false; }
  finally { clearTimeout(timer); reply?.close(); }
}
