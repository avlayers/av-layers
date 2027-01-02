/** The app with live data: stored settings first, then the link, then the view. Changes are stored from then on. */
import { loadWithRetry, waitingFeed } from '@av/feed';
import { update, act, connect, feed, firstPlace, isCommand, isMapMoving, render, S, startHour } from '@av/state';
import { readLink } from '@av/state/link';
import { borrowSettings, countVisit, isFirstVisit, keepsPacks, localStore, restore } from '@av/state/store';
import { start } from './app.ts';
import { follow, tellMissed } from './places/follow.ts';
import { firstLook, preloadLand } from './shell/firstlook.ts';
import { reloadOnDeploy } from './shell/fresh.ts';
import { keepTime } from './shell/minute.ts';
import { welcome } from './shell/welcome.ts';
import { keepWorker, openNewVersion, takeNewVersion } from './shell/worker.ts';
import { writeBack } from './shell/writeback.ts';
import './styles/index.css';

/** Delay of the service worker after the first look, ms, because it downloads the app again. */
const WORKER_DELAY_MS = 4000;
const API_BASE = import.meta.env.AV_API_BASE ?? 'http://localhost:8787';
let reporter: Promise<ReturnType<typeof import('@av/client/error-report').installClientErrorReporter>> | undefined;
const reportError = (kind: 'start' | 'error' | 'webgl', error?: unknown, fallback?: string): void => {
  reporter ??= import('@av/client/error-report').then(m =>
    m.installClientErrorReporter({ app: 'web', apiBaseUrl: API_BASE, listen: false })
  );
  void reporter.then(r => r.report(kind, error, fallback)).catch(() => {});
};
addEventListener('error', e =>
  reportError('error', e.error ?? e.message, e.filename ? `${e.filename}:${e.lineno || 0}:${e.colno || 0}` : undefined)
);
addEventListener('unhandledrejection', e => reportError('error', e.reason));
addEventListener('webglcontextlost', () => reportError('webgl'), true);

function run(root: HTMLElement): void {
  void openNewVersion().catch(() => {});
  /** Memory of the device, GB. Safari and Firefox do not report it. */
  const { deviceMemory: memory = 4 } = navigator as Navigator & { readonly deviceMemory?: number };
  const link = readLink(location.search);
  const settled = firstLook(link.site !== null);
  const live = loadWithRetry(async () => (await import('@av/feed/live')).createLiveFeed).then(createLiveFeed =>
    createLiveFeed({
      api: API_BASE,
      airspace: import.meta.env.VITE_AIRSPACE ?? '',
      memory,
      landAfter: settled,
      /* areas are drawn offline by the worker */
      offline: 'serviceWorker' in navigator ? () => import('./shell/offline.ts').then(m => m.host) : undefined,
      isMoving: isMapMoving,
      /* a route kept in v1 has its area, which keepsPacks() reads */
      tracksAreas: () => keepsPacks() || S.saved.length > 0
    })
  );
  const store = localStore();
  reloadOnDeploy(takeNewVersion);
  const { timeZone: zone } = Intl.DateTimeFormat().resolvedOptions();
  restore(store, { language: navigator.language, zone, now: Date.now() });
  const hasPlace = !!(link.camera || link.site || link.route || link.glide);
  const startsAtHome = isFirstVisit(store) && !hasPlace;
  start({
    root,
    feed: waitingFeed(),
    begin() {
      if (startsAtHome) {
        firstPlace(zone);
        update(S, { t: startHour(true) });
      }
      borrowSettings(() => follow(link));
    },
    async ground(look) {
      await settled;
      return (await loadWithRetry(() => import('./map/land.ts').then(m => m.land)))(look);
    },
    settled
  });
  void live.then(connect).then(preloadLand);
  void live.then(({ zoned }) => zoned).then(tellMissed, tellMissed);
  welcome(root, countVisit(store));
  writeBack(root, store);
  keepTime(live);
  void settled.then(() => setTimeout(() => void keepWorker().catch(() => {}), WORKER_DELAY_MS));
}

const root = document.querySelector<HTMLElement>('#app')!;
/* every request needs AbortSignal.any; browsers older than BROWSER_FLOOR (vite.config.ts) do not have it */
if (typeof AbortSignal.any === 'function') run(root);
else {
  reportError('start', new Error('BelowFloor'));
  root.textContent = 'Browser too old';
}

if (import.meta.env.DEV) Object.assign(globalThis, { windmark: { act, isCommand, render, S, feed } });
