/** The parts that load on first use, each from its own bundle. `warmUp` loads the rest while the app is idle. */
import { defineLazy, defineRest } from './core/run.ts';
import type { MorePage } from './pages/more/index.ts';
import { registerRelief } from './parts/doors.tsx';
import { registerPages, registerPanes, warmUp } from './parts/panes.ts';

const launch = () => import('./launch/Launch.tsx').then(({ launchPane }) => launchPane);
const board = () => import('./board/Board.tsx').then(({ boardPane }) => boardPane);
const layers = () => import('./layers/Layers.tsx').then(({ layersPane }) => layersPane);
const glide = () => import('./glide/Glide.tsx').then(({ glidePane }) => glidePane);
const route = () => import('./route/Route.tsx').then(({ routePane }) => routePane);
const zone = () => import('./zone/Zone.tsx').then(({ zonePane }) => zonePane);
const frame = () => import('./offline/Frame.tsx').then(({ framePane }) => framePane);
const relief = () => import('./relief/Relief.tsx').then(({ reliefParts }) => reliefParts);
const wide = () => import('./shell/wide/Wide.tsx');
const keys = () => import('./shell/keys.ts');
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
  briefing: { name: 'Briefing', load: () => import('./pages/Briefing.tsx').then(({ Briefing }) => Briefing) },
  guide: { name: 'Guide', load: guide },
  settings: { name: 'Settings', load: settings },
  keys: { name: 'Keyboard shortcuts', load: more('keys') },
  sources: { name: 'Data sources', load: more('sources') },
  report: { name: 'Report a problem', load: more('report') },
  privacy: { name: 'Privacy', load: more('privacy') },
  assistants: { name: 'AI assistants', load: more('assistants') },
  install: { name: 'Install app', load: more('install') }
});
registerRelief(relief);

/* commands that may run before their part is loaded. Without an entry a command loads every part. */
defineLazy(['page', 'span'], launch);
defineLazy(['board', 'list', 'list-days', 'cell'], board);
defineLazy(['glide', 'glide-from'], glide);
defineLazy(['route', 'route-set', 'route-load'], route);
defineLazy(['zone'], zone);
defineLazy(['frame'], frame);
defineLazy(['relief', 'stand', 'north', 'relief-aim', 'relief-zoom', 'relief-step', 'relief-tap'], relief);
defineLazy(['big'], wide);
defineLazy(['zoom', 'drag', 'charts', 'whole'], keys);
defineLazy(['units', 'words'], settings);
defineLazy(['guide'], guide);
defineRest(() => Promise.all([warmUp(), relief(), wide()]));
