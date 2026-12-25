/** The parts that load on first use, each from its own bundle. `warmUp` loads the rest while the app is idle. */
import { defineLazy } from './core/run.ts';
import { relief } from './parts/doors.tsx';
import { registerPages, registerPanes } from './parts/panes.ts';

const launch = () => import('./launch/Launch.tsx');
const board = () => import('./board/Board.tsx');
const glide = () => import('./glide/Glide.tsx');
const route = () => import('./route/Route.tsx');
const zone = () => import('./zone/Zone.tsx');
const frame = () => import('./offline/Frame.tsx');
const view = () => import('./relief/Relief.tsx');
const you = () => import('./pages/you/You.tsx');
const more = () => import('./pages/more/index.ts');

registerPanes({
  launch: async () => (await launch()).launchPane,
  board: async () => (await board()).boardPane,
  layers: async () => (await import('./layers/Layers.tsx')).layersPane,
  glide: async () => (await glide()).glidePane,
  route: async () => (await route()).routePane,
  zone: async () => (await zone()).zonePane,
  frame: async () => (await frame()).framePane
});
registerPages({
  find: { name: 'Find a place', load: async () => (await import('./pages/find/Find.tsx')).Find },
  offline: { name: 'Saved areas', load: async () => (await import('./offline/Offline.tsx')).Offline },
  share: { name: 'Share', load: async () => (await import('./share/Share.tsx')).Share },
  driver: { name: 'Pickup', load: async () => (await import('./share/Driver.tsx')).Driver },
  guest: { name: 'Shared forecast', load: async () => (await import('./share/Guest.tsx')).Guest },
  brief: { name: 'Briefing', load: async () => (await import('./pages/Brief.tsx')).Brief },
  guide: { name: 'Guide', load: async () => (await import('./guide/Guide.tsx')).Guide },
  you: { name: 'Settings', load: async () => (await you()).You },
  keys: { name: 'Keyboard shortcuts', load: async () => (await more()).Keys },
  sources: { name: 'Models and sources', load: async () => (await more()).Sources },
  report: { name: 'Report a problem', load: async () => (await more()).Report },
  privacy: { name: 'Privacy', load: async () => (await more()).Privacy },
  robot: { name: 'AI assistants', load: async () => (await more()).Robot },
  install: { name: 'Install', load: async () => (await more()).Install }
});
relief(async () => (await view()).reliefParts);

/* commands that may run before their part is loaded */
defineLazy(['page'], launch);
defineLazy(['board', 'list', 'pair', 'cell'], board);
defineLazy(['glide'], glide);
defineLazy(['route', 'route-set', 'route-load'], route);
defineLazy(['zone'], zone);
defineLazy(['frame'], frame);
defineLazy(['relief', 'stand', 'north', 'ride', 'relief-zoom', 'relief-turn', 'relief-tap'], view);
defineLazy(['big'], () => import('./shell/wide/Wide.tsx'));
defineLazy(['units', 'words'], you);
