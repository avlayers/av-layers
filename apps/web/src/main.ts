/** The start of the app with live data: stored settings first, then the link, then the view. Changes are stored from then on. */
import { loadWithRetry, waitingFeed } from '@av/feed';
import { start } from './app.ts';
import { connect, feed } from './core/feed.ts';
import { firstHour, firstPlace } from './core/first.ts';
import { render } from './core/frames.ts';
import { readLink } from './core/link/index.ts';
import { act, isCommand } from './core/run.ts';
import { S } from './core/state.ts';
import { borrowSettings, countVisit, isFirstVisit, localStore, restore } from './core/store/index.ts';
import { follow } from './places/follow.ts';
import { firstLook } from './shell/firstlook.ts';
import { keepWorker, reloadOnDeploy } from './shell/fresh.ts';
import { keepTime } from './shell/minute.ts';
import { welcome } from './shell/welcome.ts';
import { writeBack } from './shell/writeback.ts';
import './styles/index.css';

/** Memory of the device, GB. Browsers that do not tell it count as a phone. */
const { deviceMemory: memory = 4 } = navigator as Navigator & { readonly deviceMemory?: number };
const live = loadWithRetry(async () => (await import('@av/feed/live')).createLiveFeed).then(createLiveFeed =>
  createLiveFeed({
    api: import.meta.env.AV_API_BASE ?? 'http://localhost:8787',
    airspace: import.meta.env.VITE_AIRSPACE ?? '',
    memory
  })
);
const settled = firstLook();

const root = document.querySelector<HTMLElement>('#app')!;
const store = localStore();
reloadOnDeploy();
const { timeZone: zone } = Intl.DateTimeFormat().resolvedOptions();
restore(store, { language: navigator.language, zone, now: Date.now() });
const link = readLink(location.search);
const hasPlace = !!(link.camera || link.site || link.route || link.glide);
const isFirstLook = isFirstVisit(store) && !hasPlace;
start({
  root,
  feed: waitingFeed(),
  begin() {
    if (isFirstLook) {
      firstPlace();
      S.t = firstHour(true);
    }
    borrowSettings(() => follow(link));
  },
  async ground(look) {
    await settled;
    return (await loadWithRetry(async () => (await import('./map/land.ts')).land))(look);
  },
  settled
});
void live.then(connect);
welcome(root, countVisit(store));
writeBack(root, store);
keepTime(live);

/** Delay of the service worker, ms: it downloads the app again, and the map comes first. */
const WORKER_DELAY_MS = 4000;
void settled.then(() => setTimeout(() => void keepWorker().catch(() => {}), WORKER_DELAY_MS));

if (import.meta.env.DEV) Object.assign(globalThis, { windmark: { act, isCommand, render, S, feed } });
