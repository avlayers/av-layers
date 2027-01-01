/** Writes the view to the address and to the storage once it rests, and reads what other windows have stored. */
import { loadWithRetry } from '@av/feed';
import {
  beforeDraw,
  clockNow,
  dataVersion,
  invalidate,
  isMapMoving,
  render,
  reset,
  routeRun,
  S,
  toast,
  watch
} from '@av/state';
import { save, stopSaving, syncWindows, type Store } from '@av/state/store';
import { WIPE_KEY } from '@av/versions';
import { isSliding } from './input/index.ts';

const REST_MS = 260;
type Links = typeof import('@av/state/link/write');
export function writeBack(root: HTMLElement, store: Store | null): void {
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let checked: ReturnType<Links['routeExport']>['kind'] = 'ordinary';
  let version = 0;
  /* no first paint writes a link: the writer loads with the first change, and the address keeps the opened link until then */
  let links: Links | undefined;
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
    if (!links) return void loading!.then(soon);
    const { kind, query } = links.prepareLink(S, clockNow(), { run: routeRun() });
    checked = kind;
    version = dataVersion();
    if (query === null) return;
    const address = `${location.pathname}${query}`;
    try {
      history.replaceState(history.state, '', address);
    } catch {
      /* Rate-limited. The next change writes the current address. */
    }
  };
  function soon(): void {
    clearTimeout(waiting);
    loading ??= loadWithRetry(() => import('@av/state/link/write')).then(loaded => {
      links = loaded;
    });
    /* until the map has come to rest, after a throw or on its way back */
    waiting = setTimeout(() => (isMapMoving() || isSliding() ? soon : write)(), REST_MS);
  }
  /* Revisit the address on verification, a failed read, or recovery. Avoid serializing the view during frames. */
  beforeDraw(() => {
    if (!links || waiting !== undefined || checked === 'ordinary' || version === dataVersion()) return;
    version = dataVersion();
    if (links.routeExport(S, clockNow(), routeRun()).kind !== checked) soon();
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
