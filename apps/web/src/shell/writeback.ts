/** Writes the view to the address and to the storage once it rests, and reads what other windows have stored. */
import { loadWithRetry } from '@av/feed';
import { beforeDraw, clockNow, invalidate, isMapMoving, render, reset, routeRun, S, toast, watch } from '@av/state';
import { save, stopSaving, syncWindows, type Store } from '@av/state/store';
import { WIPE_KEY } from '@av/versions';
import { isSliding } from './input/index.ts';

const REST_MS = 260;
type WriteLink = typeof import('@av/state/link/write').writeLink;
export function writeBack(root: HTMLElement, store: Store | null): void {
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let pending = false;
  /* no first paint writes a link: the writer loads with the first change, and the address keeps the opened link until then */
  let writeLink: WriteLink | undefined;
  let loading: Promise<void> | undefined;
  const refresh = (): void => {
    invalidate();
    render();
  };
  let missed = false;
  const follow = (): void => {
    missed = document.hidden || isSliding();
    if (!missed && syncWindows(store)) refresh();
  };
  const write = (): void => {
    if (missed) follow();
    waiting = undefined;
    if (!save(store, refresh)) toast('save', 'Saving failed on this device');
    /* the address of an opened link stays as it is */
    if (S.full === 'shared' || S.full === 'pickup') return;
    const run = routeRun();
    pending = run === undefined;
    if (pending) return;
    if (!writeLink) return void loading!.then(soon);
    const address = `${location.pathname}${writeLink(S, clockNow(), { run })}`;
    try {
      history.replaceState(history.state, '', address);
    } catch {
      /* Rate-limited. The next change writes the current address. */
    }
  };
  function soon(): void {
    clearTimeout(waiting);
    loading ??= loadWithRetry(async () => (await import('@av/state/link/write')).writeLink).then(loaded => {
      writeLink = loaded;
    });
    /* until the map has come to rest, after a throw or on its way back */
    waiting = setTimeout(() => (isMapMoving() || isSliding() ? soon : write)(), REST_MS);
  }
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
  addEventListener('pointerup', soon);
  addEventListener('pointercancel', soon);
  root.addEventListener('keyup', soon);
  root.addEventListener('wheel', soon, { passive: true });
  addEventListener('pagehide', () => {
    if (waiting === undefined) return;
    clearTimeout(waiting);
    write();
  });
}
