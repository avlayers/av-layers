/** The live app. First what the phone remembers, then where the link points, then the screens; after that every change is written back. */
import { insist, pending } from '@av/feed';
import { start } from './app.ts';
import { firstHour, firstPlace } from './core/first.ts';
import { readLink, type Linked } from './core/link/index.ts';
import { act, isCommand, render } from './core/run.ts';
import { S } from './core/state.ts';
import { isNew, phone, restore, visit } from './core/store/index.ts';
import { follow } from './places/follow.ts';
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
const zoned = live.then(feed => feed.zoned);
const feed = pending(live);

const hasHour = ({ at, sent, route }: Linked): boolean => at !== null || sent !== null || !!route?.start;
const hasPlace = ({ camera, site, route, glide }: Linked): boolean => !!(camera || site || route || glide);
/** With a weak signal a page that stands counts for more than an hour that is certain, ms. */
const ZONE_MS = 5000;
const zonesOrLate = (): Promise<unknown> => Promise.race([zoned, new Promise(done => setTimeout(done, ZONE_MS))]);

/** No `await` at the top of the file: the parts that load later could not share a file with this one. */
async function open(): Promise<void> {
  const root = document.querySelector<HTMLElement>('#app')!;
  const shelf = phone();
  reloadOnDeploy();
  restore(shelf, navigator.language, Date.now());
  const link = readLink(location.search);
  const isFirstLook = isNew(shelf) && !hasPlace(link);
  /* an hour in a link is an hour at its place, wherever this phone is */
  if (hasHour(link)) await zonesOrLate();
  start({
    root,
    feed,
    begin() {
      if (isFirstLook) {
        firstPlace();
        S.t = firstHour(true);
      }
      follow(link);
    },
    ground: async look => (await insist(async () => (await import('./map/land.ts')).land))(look)
  });
  welcome(root, visit(shelf));
  writeBack(root, shelf);
  keepTime(live);
}
void open();

/** The worker downloads the app once more: long after the first forecast, so it takes nothing from it. */
const WORKER_AFTER_MS = 4000;
void zoned.then(() => setTimeout(() => void keepWorker().catch(() => {}), WORKER_AFTER_MS));

if (import.meta.env.DEV) Object.assign(globalThis, { windmark: { act, isCommand, render, S, feed } });
