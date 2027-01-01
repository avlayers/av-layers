/** Commands reachable before a feature opens load only their owner. */
import { defineLazy } from '@av/state';
import type { ComponentType } from 'preact';
import type { MorePage } from './pages/more/index.ts';
import { registerViews, type Views } from './parts/panes.ts';
import { part } from './parts/lazy.ts';
import { xcFinder } from './route/finder.ts';

export const panes: Views['panes'] = {
  launch: part(() => import('./launch/Launch.tsx').then(({ launchPane }) => launchPane)),
  board: part(() => import('./board/Board.tsx').then(({ boardPane }) => boardPane)),
  layers: part(() => import('./layers/Layers.tsx').then(({ layersPane }) => layersPane)),
  glide: part(() => import('./glide/Glide.tsx').then(({ glidePane }) => glidePane)),
  route: part(() => import('./route/Route.tsx').then(({ routePane }) => routePane)),
  zone: part(() => import('./zone/Zone.tsx').then(({ zonePane }) => zonePane)),
  frame: part(() => import('./offline/Frame.tsx').then(({ framePane }) => framePane))
};
export const relief: Views['relief'] = part(() => import('./relief/Relief.tsx').then(({ reliefParts }) => reliefParts));
const more = (id: MorePage) => () => import('./pages/more/index.ts').then(({ PAGES }) => PAGES[id]);
function page(name: string, load: () => Promise<ComponentType>) {
  return { name, view: part(load) };
}
export const pages: Views['pages'] = {
  search: page('Search', () => import('./pages/search/Search.tsx').then(({ Search }) => Search)),
  offline: page('Offline areas', () => import('./offline/Offline.tsx').then(({ Offline }) => Offline)),
  share: page('Share', () => import('./share/Share.tsx').then(({ Share }) => Share)),
  pickup: page('Pickup', () => import('./share/Pickup.tsx').then(({ Pickup }) => Pickup)),
  shared: page('Shared forecast', () => import('./share/Shared.tsx').then(({ Shared }) => Shared)),
  guide: page('Guide', () => import('./guide/Guide.tsx').then(({ Guide }) => Guide)),
  settings: page('Settings', () => import('./pages/settings/Settings.tsx').then(({ Settings }) => Settings)),
  keys: page('Keyboard shortcuts', more('keys')),
  sources: page('Data sources', more('sources')),
  privacy: page('Privacy', more('privacy')),
  install: page('Install app', more('install'))
};
registerViews({ panes, pages, relief });

defineLazy(['page', 'span', 'section-read'], panes.launch.load);
defineLazy(['board', 'list', 'list-week', 'cell'], panes.board.load);
defineLazy(
  ['glide-from', 'glide-goal', 'glide-tune', 'glide-wind', 'glide-at', 'glide-rest', 'glide-route', 'dial'],
  panes.glide.load
);
defineLazy(
  [
    'route',
    'route-set',
    'route-load',
    'route-from',
    'route-page',
    'route-keep',
    'route-forget',
    'route-draw',
    'route-undo',
    'route-loop',
    'route-turn',
    'route-clear',
    'route-ground',
    'route-speed',
    'route-pick',
    'route-bend',
    'route-drop',
    'route-glide',
    'route-at',
    'route-here',
    'route-file',
    'route-copy'
  ],
  panes.route.load
);
defineLazy(['route-xc', 'xc-controlled'], () => Promise.all([panes.route.load(), xcFinder.load()]));
defineLazy(['zone', 'zone-pick', 'zone-next'], panes.zone.load);
defineLazy(['frame', 'area-size', 'area-keep'], panes.frame.load);
defineLazy(
  [
    'relief',
    'stand',
    'north',
    'relief-aim',
    'relief-zoom',
    'relief-step',
    'relief-tap',
    'relief-play',
    'relief-speed',
    'relief-mode',
    'relief-anchor',
    'relief-menu',
    'relief-lift',
    'relief-basemap',
    'relief-quality'
  ],
  relief.load
);
defineLazy(
  ['units', 'words', 'unit', 'heights', 'shade', 'version', 'send-view', 'default-limits'],
  pages.settings.view.load
);
defineLazy(['guide', 'guide-topic'], pages.guide.view.load);
defineLazy(['install', 'single-keys'], pages.keys.view.load);
defineLazy(['area-refresh', 'area-stop', 'area-retry', 'area-drop', 'area-policy'], pages.offline.view.load);
defineLazy(['search', 'go-first', 'go-spot', 'go-town', 'go-launch', 'go-summit', 'find-near'], pages.search.view.load);
defineLazy(['shared-open'], pages.shared.view.load);
defineLazy(['choose-landing', 'send-driver'], pages.pickup.view.load);
defineLazy(['copy-link', 'copy-gps'], () => import('./dom/clipboard.ts'));
defineLazy(['wipe'], () => import('./shell/wipe.ts'));

/** Loads one after the other while the app is idle, so they open at once and work offline. */
export async function warmUp(): Promise<void> {
  for (const view of [...Object.values(panes), ...Object.values(pages).map(entry => entry.view), relief])
    await view.load().catch(() => {});
  await import('./map/ondemand.ts').catch(() => {});
}
