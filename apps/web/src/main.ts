/** The live app. First what the phone remembers, then where the link points, then the screens; after that every change is written back. */
import { insist, waitingFeed } from '@av/feed';
import { start } from './app.ts';
import { firstHour, firstPlace } from './core/first.ts';
import { render } from './core/frames.ts';
import { readLink } from './core/link/index.ts';
import { act, isCommand } from './core/run.ts';
import { S } from './core/state.ts';
import { isNew, lend, phone, restore, visit } from './core/store/index.ts';
import { connect, feed } from './core/world.ts';
import { follow } from './places/follow.ts';
import { firstLook } from './shell/firstlook.ts';
import { keepWorker, reloadOnDeploy } from './shell/fresh.ts';
import { keepTime } from './shell/minute.ts';
import { welcome } from './shell/welcome.ts';
import { writeBack } from './shell/writeback.ts';
import './styles/index.css';

/** Gigabytes. Browsers that keep it to themselves count as a phone. */
const { deviceMemory: memory = 4 } = navigator as Navigator & { readonly deviceMemory?: number };
const live = insist(async () => (await import('@av/feed/live')).createLiveFeed).then(createLiveFeed =>
  createLiveFeed({
    api: import.meta.env.AV_API_BASE ?? 'http://localhost:8787',
    airspace: import.meta.env.VITE_AIRSPACE ?? '',
    memory
  })
);
const settled = firstLook();

const root = document.querySelector<HTMLElement>('#app')!;
const shelf = phone();
reloadOnDeploy();
const { timeZone: zone } = Intl.DateTimeFormat().resolvedOptions();
restore(shelf, { language: navigator.language, zone, now: Date.now() });
const link = readLink(location.search);
const hasPlace = !!(link.camera || link.site || link.route || link.glide);
const isFirstLook = isNew(shelf) && !hasPlace;
start({
  root,
  feed: waitingFeed(),
  begin() {
    if (isFirstLook) {
      firstPlace();
      S.t = firstHour(true);
    }
    lend(() => follow(link));
  },
  async ground(look) {
    await settled;
    return (await insist(async () => (await import('./map/land.ts')).land))(look);
  },
  settled
});
void live.then(connect);
welcome(root, visit(shelf));
writeBack(root, shelf);
keepTime(live);

/** The worker downloads the app once more: after the land and the other parts, ms. */
const WORKER_AFTER_MS = 4000;
void settled.then(() => setTimeout(() => void keepWorker().catch(() => {}), WORKER_AFTER_MS));

if (import.meta.env.DEV) Object.assign(globalThis, { windmark: { act, isCommand, render, S, feed } });
