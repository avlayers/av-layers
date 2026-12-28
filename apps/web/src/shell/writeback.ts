/** Writes the view to the address and to the storage once it rests, and reads what other windows have stored. */
import { WIPE_KEY } from '@av/versions';
import { clockNow } from '../core/clock.ts';
import { invalidate } from '../core/feed.ts';
import { routeRun } from '../core/forecast.ts';
import { render } from '../core/frames.ts';
import { writeLink } from '../core/link/index.ts';
import { beforeDraw, toast, watch } from '../core/run.ts';
import { reset, S } from '../core/state.ts';
import { save, stopSaving, syncWindows, type Store } from '../core/store/index.ts';
import { isMapMoving } from '../core/view.ts';

const REST_MS = 260;
export function writeBack(root: HTMLElement, store: Store | null): void {
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let pending = false;
  const write = (): void => {
    waiting = undefined;
    if (!save(store)) toast('save', 'Saving failed on this device');
    /* the address of an opened link stays as it is */
    if (S.full === 'shared' || S.full === 'pickup') return;
    const run = routeRun();
    pending = run === undefined;
    if (!pending) history.replaceState(history.state, '', `${location.pathname}${writeLink(S, clockNow(), { run })}`);
  };
  function soon(): void {
    clearTimeout(waiting);
    /* until the map has come to rest, after a throw or on its way back */
    waiting = setTimeout(() => (isMapMoving() ? soon : write)(), REST_MS);
  }
  const follow = (): void => {
    if (!document.hidden && syncWindows(store)) {
      invalidate();
      render();
    }
  };
  // Keep the original URL until the departure forecast resolves, even on a slow cold load.
  beforeDraw(() => {
    if (pending && routeRun() !== undefined) {
      pending = false;
      soon();
    }
  });
  watch(soon);
  addEventListener('storage', event => {
    if (event.key !== null && event.key !== WIPE_KEY) return follow();
    /* A wipe in another window takes precedence over queued changes, including in a hidden tab. */
    clearTimeout(waiting);
    waiting = undefined;
    stopSaving();
    reset();
    location.replace(location.pathname);
  });
  document.addEventListener('visibilitychange', follow);
  /* gestures and sliders change the state without a command */
  root.addEventListener('pointerup', soon);
  root.addEventListener('keyup', soon);
  root.addEventListener('wheel', soon, { passive: true });
  addEventListener('pagehide', () => {
    if (waiting === undefined) return;
    clearTimeout(waiting);
    write();
  });
}
