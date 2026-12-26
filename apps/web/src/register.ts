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
const you = () => import('./pages/you/You.tsx').then(({ You }) => You);
const guide = () => import('./guide/Guide.tsx').then(({ Guide }) => Guide);
/** Rarely used pages, in one bundle. */
const more = (page: MorePage) => () => import('./pages/more/index.ts').then(({ PAGES }) => PAGES[page]);

registerPanes({ launch, board, layers, glide, route, zone, frame });
registerPages({
  find: { name: 'Find a place', load: () => import('./pages/find/Find.tsx').then(({ Find }) => Find) },
  offline: { name: 'Saved areas', load: () => import('./offline/Offline.tsx').then(({ Offline }) => Offline) },
  share: { name: 'Share', load: () => import('./share/Share.tsx').then(({ Share }) => Share) },
  driver: { name: 'Pickup', load: () => import('./share/Driver.tsx').then(({ Driver }) => Driver) },
  guest: { name: 'Shared forecast', load: () => import('./share/Guest.tsx').then(({ Guest }) => Guest) },
  brief: { name: 'Briefing', load: () => import('./pages/Brief.tsx').then(({ Brief }) => Brief) },
  guide: { name: 'Guide', load: guide },
  you: { name: 'Settings', load: you },
  keys: { name: 'Keyboard shortcuts', load: more('keys') },
  sources: { name: 'Models and sources', load: more('sources') },
  report: { name: 'Report a problem', load: more('report') },
  privacy: { name: 'Privacy', load: more('privacy') },
  robot: { name: 'AI assistants', load: more('robot') },
  install: { name: 'Install', load: more('install') }
});
registerRelief(relief);

/* commands that may run before their part is loaded. Without an entry a command loads every part. */
defineLazy(['page'], launch);
defineLazy(['board', 'list', 'pair', 'cell'], board);
defineLazy(['glide', 'glide-from'], glide);
defineLazy(['route', 'route-set', 'route-load'], route);
defineLazy(['zone'], zone);
defineLazy(['frame'], frame);
defineLazy(['relief', 'stand', 'north', 'ride', 'relief-aim', 'relief-zoom', 'relief-step', 'relief-tap'], relief);
defineLazy(['big'], wide);
defineLazy(['units', 'words'], you);
defineLazy(['guide'], guide);
defineRest(() => Promise.all([warmUp(), relief(), wide()]));
