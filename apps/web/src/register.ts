/** The parts that load on first use, each from its own bundle. */
import { loadWithRetry } from '@av/feed';
import { defineLazy, defineRest } from '@av/state';
import type { MorePage } from './pages/more/index.ts';
import { registerRelief } from './parts/doors.tsx';
import { fillAll, registerPages, registerPanes } from './parts/panes.ts';

const launch = () => import('./launch/Launch.tsx').then(({ launchPane }) => launchPane);
const board = () => import('./board/Board.tsx').then(({ boardPane }) => boardPane);
const layers = () => import('./layers/Layers.tsx').then(({ layersPane }) => layersPane);
const glide = () => import('./glide/Glide.tsx').then(({ glidePane }) => glidePane);
const route = () => import('./route/Route.tsx').then(({ routePane }) => routePane);
const zone = () => import('./zone/Zone.tsx').then(({ zonePane }) => zonePane);
const frame = () => import('./offline/Frame.tsx').then(({ framePane }) => framePane);
const relief = () => import('./relief/Relief.tsx').then(({ reliefParts }) => reliefParts);
const keys = () => import('./shell/keys.ts');
const onDemand = () => import('./map/ondemand.ts');
const settings = () => import('./pages/settings/Settings.tsx').then(({ Settings }) => Settings);
const guide = () => import('./guide/Guide.tsx').then(({ Guide }) => Guide);
/** Rarely used pages, in one bundle. */
const more = (page: MorePage) => () => import('./pages/more/index.ts').then(({ PAGES }) => PAGES[page]);

registerPanes({ launch, board, layers, glide, route, zone, frame });
registerPages({
  search: { name: 'Search', load: () => import('./pages/search/Search.tsx').then(({ Search }) => Search) },
  offline: { name: 'Offline areas', load: () => import('./offline/Offline.tsx').then(({ Offline }) => Offline) },
  share: { name: 'Share', load: () => import('./share/Share.tsx').then(({ Share }) => Share) },
  pickup: { name: 'Pickup', load: () => import('./share/Pickup.tsx').then(({ Pickup }) => Pickup) },
  shared: { name: 'Shared forecast', load: () => import('./share/Shared.tsx').then(({ Shared }) => Shared) },
  guide: { name: 'Guide', load: guide },
  settings: { name: 'Settings', load: settings },
  keys: { name: 'Keyboard shortcuts', load: more('keys') },
  sources: { name: 'Data sources', load: more('sources') },
  privacy: { name: 'Privacy', load: more('privacy') },
  install: { name: 'Install app', load: more('install') }
});
registerRelief(relief);

/* commands that may run before their part is loaded. Without an entry a command loads every part. */
defineLazy(['page', 'span'], launch);
defineLazy(['board', 'list', 'list-week', 'cell'], board);
defineLazy(['glide-from'], glide);
defineLazy(['route', 'route-set', 'route-load', 'route-from'], route);
defineLazy(['route-xc'], () => Promise.all([route(), import('./route/XcFinder.tsx')]));
defineLazy(['zone'], zone);
defineLazy(['frame'], frame);
defineLazy(['relief', 'stand', 'north', 'relief-aim', 'relief-zoom', 'relief-step', 'relief-tap'], relief);
defineLazy(['zoom', 'drag', 'charts', 'whole'], keys);
defineLazy(['units', 'words'], settings);
defineLazy(['guide'], guide);
defineLazy(['wipe'], () => import('./shell/wipe.ts'));
defineRest(() => Promise.all([fillAll(), relief()]));

/** The shortcuts. A failed load is tried again, and stays missing for the reload at the next online event. */
export const listenKeysLater = (root: HTMLElement): Promise<void> =>
  loadWithRetry(async () => (await import('./shell/keys.ts')).listenKeys).then(listenKeys => listenKeys(root));
/** Loads one after the other while the app is idle, so they open at once and work offline. */
export async function warmUp(): Promise<void> {
  await fillAll();
  for (const load of [relief, onDemand]) await load().catch(() => {});
}
