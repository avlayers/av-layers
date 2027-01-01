/** Commands reachable before a feature opens load only their owner. */
import { loadWithRetry } from '@av/feed';
import { defineLazy } from '@av/state';
import type { ComponentType } from 'preact';
import type { MorePage } from './pages/more/index.ts';
import { registerViews, type Views } from './parts/panes.ts';
import { part } from './parts/lazy.ts';
import { onDemand } from './map/overlay.ts';
import { xcFinder } from './route/finder.ts';

export const panes: Views['panes'] = {
  launch: part(() => import('./launch/Launch.tsx').then(m => m.launchPane)),
  board: part(() => import('./board/Board.tsx').then(m => m.boardPane)),
  layers: part(() => import('./layers/Layers.tsx').then(m => m.layersPane)),
  glide: part(() => import('./glide/Glide.tsx').then(m => m.glidePane)),
  route: part(() => import('./route/Route.tsx').then(m => m.routePane)),
  zone: part(() => import('./zone/Zone.tsx').then(m => m.zonePane)),
  frame: part(() => import('./offline/Offline.tsx').then(m => m.framePane))
};
export const relief: Views['relief'] = part(() => import('./relief/Relief.tsx').then(m => m.reliefParts));
const more = (id: MorePage) => () => import('./pages/more/index.ts').then(m => m.PAGES[id]);
function page(name: string, load: () => Promise<ComponentType>) {
  return Object.assign(part(load), { name });
}
export const pages: Views['pages'] = {
  search: page('Search', () => import('./pages/search/Search.tsx').then(m => m.Search)),
  offline: page('Offline areas', () => import('./offline/Offline.tsx').then(m => m.Offline)),
  share: page('Share', () => import('./share/Share.tsx').then(m => m.Share)),
  pickup: page('Pickup', () => import('./share/Pickup.tsx').then(m => m.Pickup)),
  shared: page('Shared forecast', () => import('./share/Shared.tsx').then(m => m.Shared)),
  guide: page('Guide', () => import('./guide/Guide.tsx').then(m => m.Guide)),
  settings: page('Settings', () => import('./pages/settings/Settings.tsx').then(m => m.Settings)),
  keys: page('Keyboard shortcuts', more('keys')),
  sources: page('Data sources', more('sources')),
  privacy: page('Privacy', more('privacy')),
  install: page('Install app', more('install'))
};
registerViews({ panes, pages, relief });
const keys = part(() => import('./shell/keys.ts').then(m => m.listenKeys));

/* Only commands available before their view opens need a loader. View-local commands arrive with the feature itself. */
defineLazy(['page', 'span'], panes.launch.load);
defineLazy(['board', 'list', 'list-week', 'cell'], panes.board.load);
defineLazy(['glide-from'], panes.glide.load);
defineLazy(['route', 'route-set', 'route-load', 'route-from'], panes.route.load);
defineLazy(['route-xc'], () => Promise.all([panes.route.load(), xcFinder.load()]));
defineLazy(['zone'], panes.zone.load);
defineLazy(['frame', 'area-retry'], panes.frame.load);
defineLazy(['relief', 'stand', 'north', 'relief-aim', 'relief-zoom', 'relief-step', 'relief-tap'], relief.load);
defineLazy(['zoom', 'drag', 'charts', 'whole'], keys.load);
defineLazy(['units', 'words'], pages.settings.load);
defineLazy(['guide'], pages.guide.load);
defineLazy(['wipe'], () => import('./shell/wipe.ts'));

/** The shortcuts, requested beside the forecast. A failed load is tried again, and stays missing for the reload at the next online event. */
export const listenKeysSoon = (root: HTMLElement): Promise<void> =>
  loadWithRetry(keys.load).then(listenKeys => listenKeys(root));
/** Loads one after the other while the app is idle, so they open at once and work offline. */
export async function warmUp(): Promise<void> {
  for (const view of [...Object.values(panes), ...Object.values(pages), relief, onDemand])
    await view.load().catch(() => {});
}
