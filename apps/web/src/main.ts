/** The live app. First what the phone remembers, then where the link points, then the screens; after that every change is written back. */
import { insist, pending } from '@av/feed';
import { start } from './app.ts';
import { firstHour, firstPlace } from './core/first.ts';
import { follow } from './core/follow.ts';
import { readLink, writeLink } from './core/link.ts';
import { act, isCommand, render, watch } from './core/run.ts';
import { S } from './core/state.ts';
import { isNew, keep, phone, restore, visit } from './core/store.ts';
import { clockNow, tick } from './core/world.ts';
import { keepWorker, reloadOnDeploy } from './shell/fresh.ts';
import { welcome } from './shell/welcome.ts';
import './styles/index.css';

/** With a weak signal a page that stands counts for more than an hour that is certain. */
const ZONE_MS = 5000;
const root = document.querySelector<HTMLElement>('#app')!;
const shelf = phone();
const env = import.meta.env;
const live = insist(async () => (await import('@av/feed/live')).createLiveFeed).then(createLiveFeed =>
  createLiveFeed({
    api: env.AV_API_BASE ?? 'http://localhost:8787',
    airspace: env.VITE_AIRSPACE ?? '',
    memory: (navigator as Navigator & { readonly deviceMemory?: number }).deviceMemory ?? 4
  })
);
const feed = pending(live);

reloadOnDeploy();
restore(shelf, navigator.language, Date.now());
const link = readLink(location.search);
const first = isNew(shelf) && !link.camera && !link.site && !link.route && !link.glide;
/* an hour in a link is an hour at its place, wherever this phone is */
if (link.at !== null || link.sent !== null || link.route?.start)
  await Promise.race([
    live.then(({ zoned }) => zoned),
    new Promise(done => {
      setTimeout(done, ZONE_MS);
    })
  ]);
start({
  root,
  feed,
  begin: () => {
    if (first) {
      firstPlace();
      S.t = firstHour(true);
    }
    follow(link);
  },
  ground: async look => (await insist(async () => (await import('./map/land.ts')).land))(look)
});
welcome(root, visit(shelf));
/* after the first forecast, so it takes nothing from it */
void live.then(({ zoned }) => zoned).then(() => setTimeout(() => void keepWorker().catch(() => {}), 4000));

/* the address and the phone's memory follow what is on the screen, once it rests */
const REST_MS = 260;
let waiting: ReturnType<typeof setTimeout> | undefined;
const note = (): void => {
  waiting = undefined;
  keep(shelf);
  if (S.full !== 'guest') history.replaceState(null, '', `${location.pathname}${writeLink(S, clockNow())}`);
};
const soon = (): void => {
  clearTimeout(waiting);
  waiting = setTimeout(note, REST_MS);
};
watch(soon);
root.addEventListener('pointerup', soon);
root.addEventListener('wheel', soon, { passive: true });
addEventListener('pagehide', () => {
  if (waiting !== undefined) note();
});
let whole = false;
void live.then(() => {
  whole = true;
});
/* some browsers never ask twice for a file that failed: without the feed only a new start helps */
addEventListener('online', () => {
  if (whole) act('retry');
  else location.reload();
});
/* a minute passed, or the phone woke up: now moves on, and a newer forecast may be out */
const minute = (): void => {
  if (document.visibilityState !== 'visible') return;
  tick();
  void live.then(({ renew }) => {
    renew();
  });
  render();
};
document.addEventListener('visibilitychange', minute);
setInterval(minute, 60_000);

if (env.DEV) Object.assign(globalThis, { windmark: { act, isCommand, render, S, feed } });
