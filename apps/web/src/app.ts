/** Starts the app and draws the screen. */
import { h, render as renderInto } from 'preact';
import type { Feed } from '@av/feed';
import type { Ground } from '@av/map';
import type { LandTheme } from '@av/tokens';
import { syncClock } from './core/clock.ts';
import { startHour } from './core/first.ts';
import { beat, setDraw } from './core/frames.ts';
import './dom/install.ts';
import { beginDraw, connect } from './core/feed.ts';
import { isSavingData } from './core/net.ts';
import { runBeforeDraw } from './core/run.ts';
import { S } from './core/state.ts';
import { onTrend } from './core/trend.ts';
import { watchSize } from './dom/measure.ts';
import './layers/commands.ts';
import { measureCovers } from './map/covers.ts';
import { keepInSight } from './map/camera.ts';
import { mapStage, setGround, syncMap } from './map/MapView.tsx';
import { settle } from './parts/pane/index.ts';
import './places/commands.ts';
import { completeSaved, updatePlace } from './places/open.ts';
import { warmUp } from './register.ts';
import { App } from './shell/App.tsx';
import { keepBack, listenBack } from './shell/backbutton.ts';
import { followFocus } from './shell/focus.ts';
import { listen } from './shell/input/index.ts';
import { keepTip } from './shell/input/tip.ts';
import { fadeOutMissing, partsNow } from './shell/leaving.ts';
import './shell/pages.ts';
import './shell/wipe.ts';

function drawApp(root: HTMLElement): void {
  beginDraw();
  updatePlace();
  syncClock();
  completeSaved();
  runBeforeDraw();
  const before = partsNow(root);
  const follow = followFocus(root);
  renderInto(h(App, {}), root);
  settle();
  follow();
  keepTip();
  fadeOutMissing(root, before);
  /* another layout gives the map another size */
  mapStage()?.measure();
  keepInSight();
  const map = root.querySelector<HTMLElement>('.map');
  if (map) measureCovers(map);
  syncMap();
  keepBack();
  /* browser tests wait for this */
  root.dataset['shell'] = 'ready';
}
/** Longest wait, ms, because a slow phone is never idle while it draws the wind. Safari has no idle callback. */
const IDLE_MS = 1200;
function whenIdle(run: () => void): void {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: IDLE_MS });
  else setTimeout(run, IDLE_MS);
}

interface Host {
  readonly root: HTMLElement;
  readonly feed: Feed;
  readonly ground: (look: LandTheme) => Promise<Ground>;
  /** Sets the first view. Runs once the feed is connected, which knows the local time. */
  readonly begin?: () => void;
  /** The other parts load after this. */
  readonly settled?: Promise<void>;
}
export function start({ root, feed, ground, begin, settled = Promise.resolve() }: Host): void {
  connect(feed);
  setGround(ground);
  watchSize(root);
  S.t = startHour(false);
  begin?.();
  setDraw(() => drawApp(root));
  onTrend(() => beat('page'));
  listen(root);
  listenBack();
  whenIdle(() => void import('./shell/keys.ts').then(({ listenKeys }) => listenKeys(root)));
  void settled.then(() => {
    if (!isSavingData()) whenIdle(() => void warmUp());
  });
}
