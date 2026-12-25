/** Assembles the app: registers panes, pages and commands, and draws the screen. */
import { h, render as renderInto } from 'preact';
import type { Feed } from '@av/feed';
import type { Ground } from '@av/map';
import type { LandName } from '@av/tokens';
import { firstHour } from './core/first.ts';
import { beat, setDraw } from './core/frames.ts';
import './core/install.ts';
import { connect } from './core/feed.ts';
import { isSavingData } from './core/net.ts';
import { defineLazy, runBeforeDraw } from './core/run.ts';
import { watchSize } from './core/size.ts';
import { S } from './core/state.ts';
import { onTrend } from './core/trend.ts';
import './layers/commands.ts';
import { blockedBy } from './map/blocked.ts';
import { keepFrame } from './map/camera.ts';
import { syncMap, setGround } from './map/MapView.tsx';
import { setBlocked } from './map/scene.tsx';
import { relief } from './parts/doors.tsx';
import { settle } from './parts/pane/index.ts';
import { page, pane, warmUp } from './parts/panes.ts';
import './places/commands.ts';
import { completeSaved, updatePlace } from './places/open.ts';
import { App } from './shell/App.tsx';
import { keepBack, listenBack } from './shell/backbutton.ts';
import { followFocus, listenFocus } from './shell/focus.ts';
import { listen } from './shell/input/index.ts';
import { listenKeys } from './shell/keys.ts';
import { fadeOutMissing, partsNow } from './shell/leaving.ts';
import './shell/pages.ts';
import './shell/wipe.ts';

/* each part is a separate bundle that loads on first use; `warmUp` loads the rest while the app is idle */
pane('launch', async () => (await import('./launch/Launch.tsx')).launchPane);
pane('board', async () => (await import('./board/Board.tsx')).boardPane);
pane('layers', async () => (await import('./layers/Layers.tsx')).layersPane);
pane('glide', async () => (await import('./glide/Glide.tsx')).glidePane);
pane('route', async () => (await import('./route/Route.tsx')).routePane);
pane('zone', async () => (await import('./zone/Zone.tsx')).zonePane);
pane('frame', async () => (await import('./offline/Frame.tsx')).framePane);
relief(async () => (await import('./relief/Relief.tsx')).reliefParts);

page('find', 'Find a place', async () => (await import('./pages/find/Find.tsx')).Find);
page('offline', 'Saved areas', async () => (await import('./offline/Offline.tsx')).Offline);
page('share', 'Share', async () => (await import('./share/Share.tsx')).Share);
page('driver', 'Pickup', async () => (await import('./share/Driver.tsx')).Driver);
page('guest', 'Shared forecast', async () => (await import('./share/Guest.tsx')).Guest);
page('brief', 'Briefing', async () => (await import('./pages/Brief.tsx')).Brief);
page('guide', 'Guide', async () => (await import('./guide/Guide.tsx')).Guide);
page('you', 'Settings', async () => (await import('./pages/you/You.tsx')).You);
page('keys', 'Keyboard shortcuts', async () => (await import('./pages/more/index.ts')).Keys);
page('sources', 'Models and sources', async () => (await import('./pages/more/index.ts')).Sources);
page('report', 'Report a problem', async () => (await import('./pages/more/index.ts')).Report);
page('privacy', 'Privacy', async () => (await import('./pages/more/index.ts')).Privacy);
page('robot', 'AI assistants', async () => (await import('./pages/more/index.ts')).Robot);
page('install', 'Install', async () => (await import('./pages/more/index.ts')).Install);

/* commands that may run before their part is loaded */
defineLazy(['page'], () => import('./launch/Launch.tsx'));
defineLazy(['board', 'list', 'pair', 'cell'], () => import('./board/Board.tsx'));
defineLazy(['glide'], () => import('./glide/Glide.tsx'));
defineLazy(['route', 'route-set', 'route-load'], () => import('./route/Route.tsx'));
defineLazy(['zone'], () => import('./zone/Zone.tsx'));
defineLazy(['frame'], () => import('./offline/Frame.tsx'));
defineLazy(
  ['relief', 'stand', 'north', 'ride', 'relief-zoom', 'relief-turn', 'relief-tap'],
  () => import('./relief/Relief.tsx')
);
defineLazy(['big'], () => import('./shell/wide/Wide.tsx'));
defineLazy(['units', 'words'], () => import('./pages/you/You.tsx'));

function drawApp(root: HTMLElement): void {
  updatePlace();
  completeSaved();
  runBeforeDraw();
  const before = partsNow(root);
  const follow = followFocus(root);
  renderInto(h(App, {}), root);
  settle();
  follow();
  fadeOutMissing(root, before);
  keepFrame();
  const map = root.querySelector<HTMLElement>('.map');
  if (map) setBlocked(blockedBy(map));
  syncMap();
  keepBack();
  /* browser tests wait for this */
  root.dataset['shell'] = 'ready';
}
/** Delay in Safari, which has no idle callback, ms. */
const IDLE_MS = 1200;
function whenIdle(run: () => void): void {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run);
  else setTimeout(run, IDLE_MS);
}

interface Host {
  readonly root: HTMLElement;
  readonly feed: Feed;
  readonly ground: (look: LandName) => Promise<Ground>;
  /** Sets the first view. Runs once the feed is connected, which knows the local time. */
  readonly begin?: () => void;
  /** The other parts load after this. */
  readonly settled?: Promise<void>;
}
export function start({ root, feed, ground, begin, settled = Promise.resolve() }: Host): void {
  connect(feed);
  setGround(ground);
  watchSize(root);
  S.t = firstHour(false);
  begin?.();
  setDraw(() => drawApp(root));
  onTrend(beat);
  listen(root);
  listenKeys(root);
  listenFocus(root);
  listenBack();
  void settled.then(() => {
    if (!isSavingData()) whenIdle(() => void warmUp());
  });
}
