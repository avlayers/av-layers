/** Puts the parts of the app together: what each pane and page is made of, and what happens around every draw. */
import { h, render as renderInto } from 'preact';
import type { Feed } from '@av/feed';
import type { Ground, GroundLook } from '@av/map';
import { onTurned } from './core/bars.ts';
import { beat } from './core/beat.ts';
import { firstHour } from './core/first.ts';
import { adopt, arrive } from './core/places.ts';
import { defineLater, drawWith, prepare, render } from './core/run.ts';
import { S } from './core/state.ts';
import { connect } from './core/world.ts';
import './layers/commands.ts';
import { keepFrame } from './map/camera.ts';
import { syncMap, useGround } from './map/MapView.tsx';
import { setBlocked } from './map/scene.tsx';
import { App } from './shell/App.tsx';
import { mourn, remember } from './shell/ghosts.ts';
import { listen } from './shell/hands.ts';
import './shell/install.ts';
import { listenKeys } from './shell/keys.ts';
import { settle } from './shell/pane.ts';
import { page, pane, warmUp } from './shell/panes.ts';
import './shell/pages.ts';
import { watchSize } from './shell/size.ts';

/* every part of the app is its own file, loaded on its first use; `warmUp` brings the rest in once the phone is idle */
pane('launch', async () => (await import('./launch/Launch.tsx')).launchPane);
defineLater(['page', 'above'], () => import('./launch/Launch.tsx'));
pane('board', async () => (await import('./board/Board.tsx')).boardPane);
defineLater(['board', 'list', 'pair', 'cell'], () => import('./board/Board.tsx'));
pane('layers', async () => (await import('./layers/Layers.tsx')).layersPane);
pane('glide', async () => (await import('./glide/Glide.tsx')).glidePane);
defineLater(['glide'], () => import('./glide/Glide.tsx'));
pane('route', async () => (await import('./route/Route.tsx')).routePane);
defineLater(['route', 'route-set', 'route-load'], () => import('./route/Route.tsx'));
pane('zone', async () => (await import('./zone/Zone.tsx')).zonePane);
defineLater(['zone', 'zone-at'], () => import('./zone/Zone.tsx'));
pane('frame', async () => (await import('./offline/Offline.tsx')).framePane);
defineLater(['frame'], () => import('./offline/Offline.tsx'));
defineLater(['relief', 'stand', 'north', 'ride'], () => import('./relief/Relief.tsx'));
defineLater(['big'], () => import('./shell/Wide.tsx'));

page('find', async () => (await import('./pages/Find.tsx')).Find);
page('offline', async () => (await import('./offline/Offline.tsx')).Offline);
page('share', async () => (await import('./share/Share.tsx')).Share);
page('driver', async () => (await import('./share/Share.tsx')).Driver);
page('guest', async () => (await import('./share/Guest.tsx')).Guest);
page('brief', async () => (await import('./pages/Brief.tsx')).Brief);
page('guide', async () => (await import('./guide/Guide.tsx')).Guide);
page('you', async () => (await import('./pages/You.tsx')).You);
page('keys', async () => (await import('./pages/You.tsx')).Keys);
page('sources', async () => (await import('./pages/You.tsx')).Sources);
page('report', async () => (await import('./pages/You.tsx')).Report);
page('privacy', async () => (await import('./pages/You.tsx')).Privacy);
page('robot', async () => (await import('./pages/You.tsx')).Robot);
page('install', async () => (await import('./pages/You.tsx')).Install);
defineLater(['units', 'words'], () => import('./pages/You.tsx'));

/** Labels and marks keep clear of the buttons. */
function measureButtons(root: HTMLElement): void {
  const map = root.querySelector('.map')?.getBoundingClientRect();
  if (!map) return;
  setBlocked(
    [...root.querySelectorAll('.fab, .key, .ruler, .wind-height, .signal')].map(el => {
      const box = el.getBoundingClientRect();
      return [
        box.left - map.left - 3,
        box.top - map.top - 3,
        box.right - map.left + 3,
        box.bottom - map.top + 3
      ] as const;
    })
  );
}

interface Host {
  readonly root: HTMLElement;
  readonly feed: Feed;
  readonly ground: (look: GroundLook) => Promise<Ground>;
  /** What the first screen shows, once the feed can say what time it is there. */
  readonly begin?: () => void;
}
export function start({ root, feed, ground, begin }: Host): void {
  connect(feed);
  useGround(ground);
  watchSize(root);
  S.t = firstHour(false);
  begin?.();
  drawWith(() => {
    arrive();
    adopt();
    prepare();
    const before = remember(root);
    renderInto(h(App, {}), root);
    settle();
    mourn(root, before);
    keepFrame();
    measureButtons(root);
    syncMap();
    root.dataset['shell'] = 'ready';
  });
  onTurned(beat);
  listen(root);
  listenKeys(root);
  render();
  const idle = globalThis.requestIdleCallback ?? ((run: () => void) => setTimeout(run, 1200));
  idle(() => void warmUp());
}
