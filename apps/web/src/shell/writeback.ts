/** Writes the view to the address and to the storage once it rests, and reads what other windows have stored. */
import { beforeDraw, clockNow, invalidate, isMapMoving, render, reset, routeRun, S, toast, watch } from '@av/state';
import { writeLink } from '@av/state/link';
import { save, stopSaving, syncWindows, type Store } from '@av/state/store';
import { WIPE_KEY } from '@av/versions';

const REST_MS = 260;
export function writeBack(root: HTMLElement, store: Store | null): void {
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let pending = false;
  const runToWrite = () => (S.starting || S.scrub ? undefined : routeRun());
  const write = (): void => {
    waiting = undefined;
    if (!save(store)) toast('save', 'Saving failed on this device');
    /* the address of an opened link stays as it is */
    if (S.full === 'shared' || S.full === 'pickup') return;
    const run = runToWrite();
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
  // Wait for the local start hour and the departure forecast before putting them in the address.
  beforeDraw(() => {
    if (pending && runToWrite() !== undefined) {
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
  for (const event of ['pointerup', 'pointercancel', 'keyup', 'wheel'])
    root.addEventListener(event, soon, { passive: true });
  addEventListener('pagehide', () => {
    if (waiting === undefined) return;
    clearTimeout(waiting);
    write();
  });
}
