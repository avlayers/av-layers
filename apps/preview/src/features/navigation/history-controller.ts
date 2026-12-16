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
}

interface HistoryController {
  read(search: string): ReturnType<typeof previewQuery>;
  readView(): PreviewViewState | null;
  write(state: PreviewUrlState, mode: 'push' | 'replace', allowed: boolean, view?: PreviewViewState): boolean;
  beginRestore(): number;
  endRestore(generation: number): void;
  cancelRestore(): void;
  restoring(): boolean;
  revision(): number;
}

/** URL projection, history mode and restoration suppression for the preview. */
export function createHistoryController(host: HistoryHost, offline: boolean): HistoryController {
  let revision = 0, active: number | null = null, lastView: PreviewViewState | null = null;
  const currentView = () => (host.state ? readPreviewView(host.state()) : lastView);
  return {
    read(search) { return previewQuery(search, offline); },
    readView() { return host.state ? readPreviewView(host.state()) : null; },
    write(state, mode, allowed, view) {
      if (!allowed || active !== null) return false;
      const next = previewUrl(host.pathname(), state);
      const sameUrl = next === `${host.pathname()}${host.search()}`;
      if (sameUrl && (view === undefined || sameView(currentView(), view))) return false;
      const data = view !== undefined ? { avView: view } : undefined;
      if (view !== undefined) lastView = view;
      (mode === 'push' ? host.push : host.replace)(next, data);
      return true;
    },
    beginRestore() { active = ++revision; lastView = null; return active; },
    endRestore(generation) { if (active === generation) active = null; },
    cancelRestore() { active = null; },
    restoring() { return active !== null; },
    revision() { return revision; }
  };
}
