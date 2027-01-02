/** Writes the view to the address and to the storage once it rests, and reads what other windows have stored. */
import { loadWithRetry } from '@av/feed';
import {
  beforeDraw,
  clockNow,
  dataVersion,
  invalidate,
  isMapMoving,
  receivingLink,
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
function keep(store: Store | null, onMerge: () => void): void {
  if (!save(store, onMerge)) toast('save', 'Saving failed on this device');
}
/**
 * Stop when the page host is disposed. Hiding the page writes whatever differs, for a return or a discarded tab: changes
 * without a command, such as playback, leave nothing waiting. Before any command the link writer is not loaded, and the
 * address keeps the opened link. A live slide is rolled back on page hide instead.
 */
export function writeBack(root: HTMLElement, store: Store | null): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  let checked: ReturnType<Links['planExport']>['kind'] = 'ordinary';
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
    keep(store, refresh);
    /* the address of an opened link stays as it is */
    if (receivingLink()) return;
    if (!links) return void loading!.then(soon);
    const { kind, query } = links.prepareLink(S, clockNow(), { run: routeRun() });
    checked = kind;
    version = dataVersion();
    if (query === null) return;
    const address = `${location.pathname}${query}`;
    if (address === `${location.pathname}${location.search}`) return;
    try {
      history.replaceState(history.state, '', address);
    } catch {
      /* Rate-limited. The next change writes the current address. */
    }
  };
  function soon(): void {
    if (signal.aborted) return;
    clearTimeout(waiting);
    loading ??= loadWithRetry(() => import('@av/state/link/write'), undefined, signal).then(
      loaded => {
        links = loaded;
      },
      () => {}
    );
    /* until the map has come to rest, after a throw or on its way back */
    waiting = setTimeout(() => (isMapMoving() || isSliding() ? soon : write)(), REST_MS);
  }
  /* Revisit the address on verification, a failed read, or recovery. Avoid serializing the view during frames. */
  const stopDraw = beforeDraw(() => {
    if (!links || waiting !== undefined || checked === 'ordinary' || version === dataVersion()) return;
    version = dataVersion();
    // Glide can settle later in this same draw when its module loaded after the address writer.
    if (S.pane === 'glide' || links.planExport(S, clockNow(), routeRun()).kind !== checked) soon();
  });
  const unwatch = watch(soon);
  function onStorage(event: StorageEvent): void {
    if (event.key !== null && event.key !== WIPE_KEY) return follow();
    /* A wipe in another window takes precedence over queued changes, including in a hidden tab. */
    clearTimeout(waiting);
    waiting = undefined;
    stopSaving();
    reset();
    location.replace(location.pathname);
  }
  addEventListener('storage', onStorage, { signal });
  document.addEventListener('visibilitychange', follow, { signal });
  /* gestures and sliders change the state without a command */
  addEventListener('pointerup', soon, { signal });
  addEventListener('pointercancel', soon, { signal });
  root.addEventListener('keyup', soon, { signal });
  root.addEventListener('wheel', soon, { signal, passive: true });
  function flush({ type }: Event): void {
    if (isSliding() || (type !== 'pagehide' && !document.hidden)) return;
    clearTimeout(waiting);
    if (waiting !== undefined || links) write();
    else keep(store, refresh);
  }
  addEventListener('pagehide', flush, { signal });
  document.addEventListener('visibilitychange', flush, { signal }); // after follow
  return () => {
    controller.abort();
    clearTimeout(waiting);
    unwatch();
    stopDraw();
  };
}
