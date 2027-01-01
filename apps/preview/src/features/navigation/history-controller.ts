import { samePoint, type GeoPoint } from '@av/client';
import { DEFAULT_GLIDE_MODE, sameGlideSettings, type GlideSettings } from '../glide/glide-settings';
import { previewQuery, previewUrl, type GlideUrlState, type PointChartView } from './url-state';

type PreviewUrlState = Parameters<typeof previewUrl>[1];

export type PreviewViewState =
  | { readonly kind: 'map' }
  | {
      readonly kind: 'point';
      readonly at: GeoPoint;
      readonly mode: 'card' | 'expanded' | 'windgram';
      readonly chart?: PointChartView;
      readonly full?: boolean;
      readonly span?: '1d' | '3d';
      readonly windOpen?: boolean;
      /** Point transitions with real entries behind this one. Replacements retain their owner's steps. */
      readonly pushed?: { readonly card: boolean; readonly expanded: boolean; readonly full: boolean };
    }
  | { readonly kind: 'route'; readonly encoded: string }
  | ({ readonly kind: 'glide' } & GlideUrlState)
  | { readonly kind: 'packs' };

function isPoint(value: unknown): value is GeoPoint {
  return typeof value === 'object' && value !== null &&
    typeof (value as GeoPoint).lat === 'number' && Number.isFinite((value as GeoPoint).lat) &&
    typeof (value as GeoPoint).lon === 'number' && Number.isFinite((value as GeoPoint).lon);
}

function isChartView(value: unknown): value is PointChartView {
  return value === 'windgram' || value === 'sounding' || value === 'meteogram' || value === 'models';
}

function isGlideSettings(value: unknown): value is GlideSettings {
  if (typeof value !== 'object' || value === null) return false;
  const s = value as Record<string, unknown>;
  return typeof s.ratio === 'number' && Number.isFinite(s.ratio)
    && typeof s.speedKmh === 'number' && Number.isFinite(s.speedKmh)
    && typeof s.extraM === 'number' && Number.isFinite(s.extraM)
    && typeof s.extraSinkMs === 'number' && Number.isFinite(s.extraSinkMs)
    && typeof s.minArrival === 'number' && Number.isFinite(s.minArrival);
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
    const { at, mode, chart, full, span, windOpen, pushed } = view as { pushed?: unknown; at?: unknown; mode?: unknown; chart?: unknown; full?: unknown; span?: unknown; windOpen?: unknown };
    if (!isPoint(at) || (mode !== 'card' && mode !== 'expanded' && mode !== 'windgram')) return null;
    const steps = pushed && typeof pushed === 'object' ? pushed as Record<string, unknown> : null;
    return {
      kind: 'point',
      ...(steps ? { pushed: { card: steps.card === true, expanded: mode === 'expanded' && steps.expanded === true, full: full === true && steps.full === true } } : {}),
      at: { lat: at.lat, lon: at.lon },
      mode,
      ...(isChartView(chart) ? { chart } : {}),
      ...(full === true ? { full: true } : {}),
      ...(span === '1d' || span === '3d' ? { span } : {}),
      ...(windOpen === true ? { windOpen: true } : {})
    };
  }
  if (kind === 'glide') {
    const { from, to, mode, settings } = view as { from?: unknown; to?: unknown; mode?: unknown; settings?: unknown };
    if (!isPoint(from)) return null;
    const rawName = (from as { name?: unknown }).name;
    const name = typeof rawName === 'string' ? rawName : undefined;
    return {
      kind: 'glide',
      from: { lat: from.lat, lon: from.lon, ...(name ? { name } : {}) },
      ...(isPoint(to) ? { to: { lat: to.lat, lon: to.lon } } : {}),
      ...(mode === 'Forecast' || mode === 'Still air' ? { mode } : {}),
      ...(isGlideSettings(settings) ? { settings: { ratio: settings.ratio, speedKmh: settings.speedKmh, extraM: settings.extraM, extraSinkMs: settings.extraSinkMs, minArrival: settings.minArrival } } : {})
    };
  }
  return null;
}

/** A point earns a Back step only when a push adds the next panel to the same visit.
 * A link, a second point over a card and a suppressed or rejected write create no such step. */
function withPointSteps(view: Extract<PreviewViewState, { kind: 'point' }>, previous: PreviewViewState | null, push: boolean) {
  const prior = previous?.kind === 'point' && samePoint(previous.at, view.at) ? previous : null;
  const card = push && view.mode === 'card' ? previous?.kind !== 'point' : !!prior?.pushed?.card;
  const expanded = view.mode === 'expanded' && (push && !view.full ? prior?.mode === 'card' : !!prior?.pushed?.expanded);
  const full = !!view.full && (push ? !!prior && prior.mode !== 'card' && !prior.full : !!prior?.pushed?.full);
  return card || expanded || full ? { ...view, pushed: { card, expanded, full } } : view;
}

function sameView(a: PreviewViewState | null, b: PreviewViewState | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'map' || a.kind === 'packs') return true;
  if (a.kind === 'route' && b.kind === 'route') return a.encoded === b.encoded;
  if (a.kind === 'point' && b.kind === 'point') {
    return samePoint(a.at, b.at) && a.mode === b.mode && (a.chart ?? 'windgram') === (b.chart ?? 'windgram')
      && Boolean(a.full) === Boolean(b.full) && (a.span ?? '') === (b.span ?? '') && Boolean(a.windOpen) === Boolean(b.windOpen);
  }
  if (a.kind === 'glide' && b.kind === 'glide') {
    return samePoint(a.from, b.from) && (a.from.name ?? '') === (b.from.name ?? '') && samePoint(a.to ?? null, b.to ?? null)
      && (a.mode ?? DEFAULT_GLIDE_MODE) === (b.mode ?? DEFAULT_GLIDE_MODE) && sameGlideSettings(a.settings, b.settings);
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
  /** True for an immediate commit. A deferred write also reports its final query to `committed`. */
  write(state: PreviewUrlState, mode: 'push' | 'replace', view?: PreviewViewState, committed?: (search: string) => void): boolean;
  beginRestore(): number;
  endRestore(generation: number): void;
  cancelRestore(): void;
  restoring(): boolean;
  revision(): number;
  /** Adds the entry that system Back pops to close the open layers; one at most, however many stack. */
  holdLayer(): void;
  /** Drops that entry once the last layer has closed in the app. */
  releaseLayer(): void;
  /** Step over a held layer entry. If the browser refuses the traversal, finish locally. */
  traverse(delta: number, fallback?: () => void): void;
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
  const later = (work: () => void) => { if (popping) { queue.push(work); return true; } return false; };
  // Browsers can rate-limit writes. Only a committed entry can own a Back step.
  const commit = (mode: 'push' | 'replace', url: string, data: unknown): boolean => {
    try { host[mode](url, data); return true; } catch { return false; }
  };
  const go = (delta: number): boolean => {
    if (!host.go) return false;
    try { host.go(delta); return true; } catch { return false; }
  };
  // A reload or a blocked pop leaves the layer's entry current with nothing open.
  const clearLayer = () => {
    const state = host.state?.();
    if (held(state)) commit('replace', here(), { ...(state as object), [LAYER]: false });
  };
  clearLayer();
  const pop = () => {
    popping = true;
    timer = setTimeout(settle, POP_WAIT_MS);
    if (!go(-1)) { clearLayer(); settle(); }
  };
  const write: HistoryController['write'] = (state, mode, view, committed) => {
    if (active !== null) return false;
    // A point opened mid-pop closes locally. Reuse a held layer entry or replace the current one.
    if (later(() => { write(state, !armed && view?.kind === 'point' ? 'replace' : mode, view, committed); })) return false;
    const next = previewUrl(host.pathname(), state);
    const sameUrl = next === here();
    const previous = currentView();
    if (sameUrl && (view === undefined || sameView(previous, view))) return false;
    const entry = view?.kind === 'point' ? withPointSteps(view, previous, mode === 'push') : view;
    const data = entry !== undefined ? { avView: entry } : undefined;
    // While a layer holds the entry, a replace keeps it held, and a push (a view opened from the layer) takes the entry over.
    const keep = armed && mode === 'replace';
    if (!commit(armed ? 'replace' : mode, next, keep ? { ...data, [LAYER]: true } : data)) return false;
    armed = keep;
    if (entry !== undefined) lastView = entry;
    committed?.(host.search());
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
      armed = commit('push', here(), { ...(host.state?.() as object | null), [LAYER]: true });
    },
    releaseLayer() {
      if (later(() => controller.releaseLayer()) || !armed) return;
      armed = false;
      if (onEntry()) pop();
    },
    traverse(delta, fallback) {
      if (later(() => controller.traverse(delta, fallback))) return;
      // From a held entry, one more step back passes it; the layer stays open without one.
      const wasArmed = armed;
      const by = armed && delta < 0 && onEntry() ? delta - 1 : delta;
      armed = false;
      if (!go(by)) { armed = wasArmed; fallback?.(); }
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
