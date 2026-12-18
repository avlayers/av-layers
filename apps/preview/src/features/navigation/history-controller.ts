import { samePoint, type GeoPoint } from '@av/client';
import { previewQuery, previewUrl } from './url-state';

type PreviewUrlState = Parameters<typeof previewUrl>[1];

export type PreviewViewState =
  | { readonly kind: 'map' }
  | { readonly kind: 'point'; readonly at: GeoPoint; readonly mode: 'card' | 'expanded' | 'windgram'; readonly full?: boolean }
  | { readonly kind: 'route'; readonly encoded: string }
  | { readonly kind: 'glide'; readonly from: GeoPoint & { readonly name?: string }; readonly to?: GeoPoint | null }
  | { readonly kind: 'packs' };

function isPoint(value: unknown): value is GeoPoint {
  return typeof value === 'object' && value !== null &&
    typeof (value as GeoPoint).lat === 'number' && Number.isFinite((value as GeoPoint).lat) &&
    typeof (value as GeoPoint).lon === 'number' && Number.isFinite((value as GeoPoint).lon);
}

/** Reads the structured preview view from `history.state`, or null when absent or unrecognized. */
export function readPreviewView(raw: unknown): PreviewViewState | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const view = (raw as { avView?: unknown }).avView;
  if (typeof view !== 'object' || view === null) return null;
  const kind = (view as { kind?: unknown }).kind;
  if (kind === 'map' || kind === 'packs') return { kind };
  if (kind === 'route') {
    const encoded = (view as { encoded?: unknown }).encoded;
    return typeof encoded === 'string' && encoded.length > 0 ? { kind: 'route', encoded } : null;
  }
  if (kind === 'point') {
    const { at, mode, full } = view as { at?: unknown; mode?: unknown; full?: unknown };
    if (!isPoint(at) || (mode !== 'card' && mode !== 'expanded' && mode !== 'windgram')) return null;
    return { kind: 'point', at: { lat: at.lat, lon: at.lon }, mode, ...(full === true ? { full: true } : {}) };
  }
  if (kind === 'glide') {
    const { from, to } = view as { from?: unknown; to?: unknown };
    if (!isPoint(from)) return null;
    const rawName = (from as { name?: unknown }).name;
    const name = typeof rawName === 'string' ? rawName : undefined;
    return {
      kind: 'glide',
      from: { lat: from.lat, lon: from.lon, ...(name ? { name } : {}) },
      ...(isPoint(to) ? { to: { lat: to.lat, lon: to.lon } } : {})
    };
  }
  return null;
}

function sameView(a: PreviewViewState | null, b: PreviewViewState | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'map' || a.kind === 'packs') return true;
  if (a.kind === 'route' && b.kind === 'route') return a.encoded === b.encoded;
  if (a.kind === 'point' && b.kind === 'point') {
    return samePoint(a.at, b.at) && a.mode === b.mode && Boolean(a.full) === Boolean(b.full);
  }
  if (a.kind === 'glide' && b.kind === 'glide') {
    return samePoint(a.from, b.from) && (a.from.name ?? '') === (b.from.name ?? '') && samePoint(a.to ?? null, b.to ?? null);
  }
  return false;
}

interface HistoryHost {
  pathname(): string;
  search(): string;
  state?(): unknown;
  push(url: string, state?: unknown): void;
  replace(url: string, state?: unknown): void;
  go?(delta: number): void;
}

/**
 * What a popstate was: `layer` left the entry an open layer holds (close the top layer), `stale` landed on such an
 * entry with nothing open (the controller steps back over it), `swallow` ended a pop the app started, `view` is any other.
 */
export type PopKind = 'layer' | 'stale' | 'swallow' | 'view';

interface HistoryController {
  read(search: string): ReturnType<typeof previewQuery>;
  readView(): PreviewViewState | null;
  write(state: PreviewUrlState, mode: 'push' | 'replace', allowed: boolean, view?: PreviewViewState): boolean;
  beginRestore(): number;
  endRestore(generation: number): void;
  cancelRestore(): void;
  restoring(): boolean;
  revision(): number;
  /** Adds the entry that system Back pops to close the open layers; one at most, however many stack. */
  holdLayer(): void;
  /** Drops that entry once the last layer has closed in the app. */
  releaseLayer(): void;
  /** In-app Back or Forward by `delta` entries, stepping over a held layer entry. */
  traverse(delta: number): void;
  /** Classifies a popstate for `handle`, then runs the work that waited for it. */
  popped(handle: (kind: PopKind) => void): void;
}

/** How long history work waits for the popstate of a pop the app started before it goes ahead anyway. */
const POP_WAIT_MS = 1000;
const LAYER = 'avLayer';
const held = (state: unknown) => (state as Record<string, unknown> | null)?.[LAYER] === true;

/** URL projection, history mode and restoration suppression for the preview. */
export function createHistoryController(host: HistoryHost, offline: boolean): HistoryController {
  let revision = 0, active: number | null = null, lastView: PreviewViewState | null = null;
  // The layer entry: `armed` while it is the current entry; `popping` while a pop the app started awaits its popstate,
  // during which every other history call waits in `queue`, in order.
  let armed = false, popping = false, timer: ReturnType<typeof setTimeout> | undefined;
  const queue: (() => void)[] = [];
  const here = () => `${host.pathname()}${host.search()}`;
  const currentView = () => (host.state ? readPreviewView(host.state()) : lastView);
  const onEntry = () => !host.state || held(host.state());
  const settle = () => {
    popping = false;
    clearTimeout(timer);
    while (!popping && queue.length) queue.shift()!();
  };
  const pop = () => {
    popping = true;
    timer = setTimeout(settle, POP_WAIT_MS);
    host.go?.(-1);
  };
  const later = (work: () => void) => { if (popping) { queue.push(work); return true; } return false; };
  // A reload or a restored tab with a layer's entry current: nothing is open, so the entry becomes a plain one.
  if (host.state && held(host.state())) host.replace(here(), { ...(host.state() as object), [LAYER]: false });
  const write: HistoryController['write'] = (state, mode, allowed, view) => {
    if (!allowed || active !== null) return false;
    if (later(() => { write(state, mode, allowed, view); })) return mode === 'push';
    const next = previewUrl(host.pathname(), state);
    const sameUrl = next === here();
    if (sameUrl && (view === undefined || sameView(currentView(), view))) return false;
    const data = view !== undefined ? { avView: view } : undefined;
    if (view !== undefined) lastView = view;
    // While a layer holds the entry, a replace keeps it held, and a push (a view opened from the layer) takes the entry over.
    if (armed && mode === 'replace') host.replace(next, { ...data, [LAYER]: true });
    else if (armed) { armed = false; host.replace(next, data); }
    else (mode === 'push' ? host.push : host.replace)(next, data);
    return true;
  };
  const controller: HistoryController = {
    read(search) { return previewQuery(search, offline); },
    readView() { return host.state ? readPreviewView(host.state()) : null; },
    write,
    beginRestore() { active = ++revision; lastView = null; return active; },
    endRestore(generation) { if (active === generation) active = null; },
    cancelRestore() { active = null; },
    restoring() { return active !== null; },
    revision() { return revision; },
    holdLayer() {
      if (armed || later(() => controller.holdLayer())) return;
      armed = true;
      host.push(here(), { ...(host.state?.() as object | null), [LAYER]: true });
    },
    releaseLayer() {
      if (later(() => controller.releaseLayer()) || !armed) return;
      armed = false;
      if (onEntry()) pop();
    },
    traverse(delta) {
      if (later(() => controller.traverse(delta))) return;
      // From a held entry, one more step back passes it; the layer stays open without one.
      const by = armed && delta < 0 && onEntry() ? delta - 1 : delta;
      armed = false;
      host.go?.(by);
    },
    popped(handle) {
      if (popping) { popping = false; clearTimeout(timer); handle('swallow'); settle(); return; }
      if (armed) { armed = false; handle('layer'); return; }
      if (host.state && held(host.state())) { handle('stale'); pop(); return; }
      handle('view');
    }
  };
  return controller;
}
