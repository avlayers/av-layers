/** Starts the app and draws the screen. */
import { h, render as renderInto } from 'preact';
import { loadWithRetry, type Feed } from '@av/feed';
import type { Ground } from '@av/map';
import {
  update,
  beat,
  connect,
  drawScreen,
  isSavingData,
  onTrend,
  runBeforeDraw,
  S,
  setDraw,
  startHour,
  syncClock
} from '@av/state';
import type { LandTheme } from '@av/tokens';
import './dom/install.ts';
import { watchSize } from './dom/measure.ts';
import './layers/commands.ts';
import { measureCovers } from './map/covers.ts';
import { keepInSight } from './map/camera.ts';
import { mapStage, setGround, syncMap } from './map/stage.ts';
import { prepareViews } from './parts/panes.ts';
import { settle } from './parts/pane/index.ts';
import './places/commands.ts';
import { completeSaved, updatePlace } from './places/open.ts';
import { keys, warmUp } from './register.ts';
import { App } from './shell/App.tsx';
import { keepBack, listenBack } from './shell/backbutton.ts';
import { followFocus } from './shell/focus.ts';
import { listen } from './shell/input/index.ts';
import { keepTip } from './shell/input/tip.ts';
import { fadeOutMissing, partsNow } from './shell/leaving.ts';
import './shell/pages.ts';

function drawApp(root: HTMLElement, finish: () => void): void {
  runBeforeDraw(() => {
    updatePlace();
    syncClock();
    completeSaved();
  });
  prepareViews();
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
  keepBack();
  /* browser tests wait for this */
  root.dataset['shell'] = 'ready';
  syncMap(finish);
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
  update(S, { t: startHour(false) });
  begin?.();
  const draw = (finish: () => void) => drawApp(root, finish);
  setDraw(() => drawScreen(draw));
  onTrend(() => beat('page'));
  listen(root, keys);
  listenBack();
  void loadWithRetry(keys.load);
  void settled.then(() => {
    if (!isSavingData()) whenIdle(() => void warmUp());
  });
}
