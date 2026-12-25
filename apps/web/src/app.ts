/** Puts the parts of the app together: what each pane and page is made of, and what happens around every draw. */
import { h, render as renderInto } from 'preact';
import type { Feed } from '@av/feed';
import type { Ground, GroundLook } from '@av/map';
import { firstHour } from './core/first.ts';
import { beat, drawWith } from './core/frames.ts';
import './core/install.ts';
import { defineLater, prepare } from './core/run.ts';
import { watchSize } from './core/size.ts';
import { S } from './core/state.ts';
import { onTurned } from './core/turned.ts';
import { connect } from './core/world.ts';
import './layers/commands.ts';
import { blockedBy } from './map/blocked.ts';
import { keepFrame } from './map/camera.ts';
import { syncMap, useGround } from './map/MapView.tsx';
import { setBlocked } from './map/scene.tsx';
import { relief } from './parts/doors.tsx';
import { settle } from './parts/pane/index.ts';
import { page, pane, warmUp } from './parts/panes.ts';
import './places/commands.ts';
import { adopt, arrive } from './places/open.ts';
import { App } from './shell/App.tsx';
import { keepBack, listenBack } from './shell/backbutton.ts';
import { followFocus, listenFocus } from './shell/focus.ts';
import { mourn, remember } from './shell/ghosts.ts';
import { listen } from './shell/hands/index.ts';
import { listenKeys } from './shell/keys.ts';
import './shell/pages.ts';
import './shell/wipe.ts';

/* every part of the app is its own file, loaded on its first use; `warmUp` brings the rest in once the phone is idle */
pane('launch', async () => (await import('./launch/Launch.tsx')).launchPane);
pane('board', async () => (await import('./board/Board.tsx')).boardPane);
pane('layers', async () => (await import('./layers/Layers.tsx')).layersPane);
pane('glide', async () => (await import('./glide/Glide.tsx')).glidePane);
pane('route', async () => (await import('./route/Route.tsx')).routePane);
pane('zone', async () => (await import('./zone/Zone.tsx')).zonePane);
pane('frame', async () => (await import('./offline/Frame.tsx')).framePane);
relief(async () => (await import('./relief/Relief.tsx')).reliefParts);

page('find', 'Find a place', async () => (await import('./pages/find/Find.tsx')).Find);
page('offline', 'Maps without a signal', async () => (await import('./offline/Offline.tsx')).Offline);
page('share', 'Share', async () => (await import('./share/Share.tsx')).Share);
page('driver', 'For the driver', async () => (await import('./share/Driver.tsx')).Driver);
page('guest', 'A flight somebody sent you', async () => (await import('./share/Guest.tsx')).Guest);
page('brief', 'Briefing', async () => (await import('./pages/Brief.tsx')).Brief);
page('guide', 'Guide', async () => (await import('./guide/Guide.tsx')).Guide);
page('you', 'You: limits and settings', async () => (await import('./pages/you/You.tsx')).You);
page('keys', 'Keys', async () => (await import('./pages/more/index.ts')).Keys);
page('sources', 'Where the data comes from', async () => (await import('./pages/more/index.ts')).Sources);
page('report', 'Tell us what is wrong', async () => (await import('./pages/more/index.ts')).Report);
page('privacy', 'Privacy', async () => (await import('./pages/more/index.ts')).Privacy);
page('robot', 'For assistants', async () => (await import('./pages/more/index.ts')).Robot);
page('install', 'Put it on your phone', async () => (await import('./pages/more/index.ts')).Install);

/* commands that can come before the part that defines them */
defineLater(['page'], () => import('./launch/Launch.tsx'));
defineLater(['board', 'list', 'pair', 'cell'], () => import('./board/Board.tsx'));
defineLater(['glide'], () => import('./glide/Glide.tsx'));
defineLater(['route', 'route-set', 'route-load'], () => import('./route/Route.tsx'));
defineLater(['zone'], () => import('./zone/Zone.tsx'));
defineLater(['frame'], () => import('./offline/Frame.tsx'));
defineLater(['relief', 'stand', 'north', 'ride'], () => import('./relief/Relief.tsx'));
defineLater(['big'], () => import('./shell/wide/Wide.tsx'));
defineLater(['units', 'words'], () => import('./pages/you/You.tsx'));

function drawApp(root: HTMLElement): void {
  arrive();
  adopt();
  prepare();
  const before = remember(root);
  const follow = followFocus(root);
  renderInto(h(App, {}), root);
  settle();
  follow();
  mourn(root, before);
  keepFrame();
  const map = root.querySelector<HTMLElement>('.map');
  if (map) setBlocked(blockedBy(map));
  syncMap();
  keepBack();
  /* tests in a real browser wait for this */
  root.dataset['shell'] = 'ready';
}
/** Safari has no idle callback, ms. */
const IDLE_MS = 1200;
function whenIdle(run: () => void): void {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run);
  else setTimeout(run, IDLE_MS);
}

interface Host {
  readonly root: HTMLElement;
  readonly feed: Feed;
  readonly ground: (look: GroundLook) => Promise<Ground>;
  /** What the first screen shows, once the feed can say what time it is there. */
  readonly begin?: () => void;
  /** The parts behind other buttons are fetched after this. */
  readonly settled?: Promise<void>;
}
export function start({ root, feed, ground, begin, settled = Promise.resolve() }: Host): void {
  connect(feed);
  useGround(ground);
  watchSize(root);
  S.t = firstHour(false);
  begin?.();
  drawWith(() => drawApp(root));
  onTurned(beat);
  listen(root);
  listenKeys(root);
  listenFocus(root);
  listenBack();
  void settled.then(() => whenIdle(() => void warmUp()));
}
