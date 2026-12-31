import { effect, signal } from '@preact/signals';
import type { DisplayUnits, GeoPoint } from '@av/client';
import type { SpeedSpan, Turnpoint } from '@av/client/route/model';
import type { RouteProfile } from '../features/route/route-profile';
import type { Glide3DPayload, Launch } from '../features/glide/glide-view';
import type { GlideMode } from '../features/glide/glide-settings';
import type { Settings as GlideSettings } from '../features/glide/glide-model';
import { glideOpen } from './exclusive-panels';
import { offlineFixture } from './services';

/** Half-width of the 3D Snowglobe launch basin in metres (30 km across). */
export const SNOWGLOBE_RADIUS_M = 15_000;

interface SnowglobeGlideSample {
  readonly lon: number; readonly lat: number; readonly altitude: number; readonly ground: number; readonly distance: number;
}

export interface SnowglobeGlideState {
  readonly from: GeoPoint & { readonly name?: string };
  readonly groundM: number | null;
  readonly startM: number | null;
  readonly ratio: number;
  readonly settings: GlideSettings;
  readonly mode: GlideMode;
  readonly to: GeoPoint | null;
  readonly arrivalM: number | null;
  readonly distanceM: number | null;
  readonly missing: string | null;
  readonly path: readonly SnowglobeGlideSample[];
  readonly frameId?: string | null;
  readonly pending?: boolean;
  readonly pick?: (at: GeoPoint | null) => unknown;
  readonly moveLaunch?: (at: Launch) => void;
  readonly setRatio?: (ratio: number) => void;
}

export interface SnowglobeRouteState {
  readonly points: readonly Turnpoint[];
  readonly cumulative?: readonly number[];
  readonly startMs?: number;
  readonly speedMps: number;
  readonly legSpeedMps?: readonly (number | null)[];
  readonly speedSpans?: readonly SpeedSpan[];
  readonly blockedAtM?: number | null;
  /** Moves the profile's cursor, and the map's hour to `timeMs`. */
  readonly scrub?: (atM: number | null, timeMs?: number | null) => void;
  /** Optional full V1 route profile for the shared `@av/route3d` explorer. */
  readonly profile?: RouteProfile | null;
  readonly timeZone?: string;
  readonly units?: DisplayUnits;
}

/** Whether `search` opens the 3D view (`3d=1`). */
const opens3d = (search: string): boolean => new URLSearchParams(search).get('3d') === '1';
/** Old links also carry camera and glide keys that start with `3d`. */
const is3dKey = (key: string): boolean => key.startsWith('3d');
function strip3d(params: URLSearchParams): void {
  for (const key of [...params.keys()].filter(is3dKey)) params.delete(key);
}

/** Strips `3d*` parameters so `HistoryController`'s URL equality check matches `previewUrl`. */
export function withoutSnowglobeSearch(search: string): string {
  if (!search || !/[?&]3d/.test(search)) return search;
  const p = new URLSearchParams(search);
  strip3d(p);
  const next = p.toString();
  return next ? `?${next}` : '';
}

const initialOpen = typeof window !== 'undefined' && !offlineFixture && opens3d(window.location.search);

export const snowglobeOpen = signal(initialOpen);
export const snowglobeGlide = signal<SnowglobeGlideState | null>(null);
export const snowglobeRoute = signal<SnowglobeRouteState | null>(null);
export const snowglobeZoom = signal<((factor: number) => void) | null>(null);
let menuCloser: (() => boolean) | null = null;
/** The 3D view's open popover, which Back closes before the view. */
export const setSnowglobeMenuCloser = (close: (() => boolean) | null): void => { menuCloser = close; };
/** Closes the 3D view's open popover; true when one was open. */
export const closeSnowglobeMenu = (): boolean => menuCloser?.() ?? false;

let latestGlideSnapshot: SnowglobeGlideState | null = null;
let latestRouteSnapshot: SnowglobeRouteState | null = null;
let openerElement: HTMLElement | null = null;
let urlFlushHook: ((flush: () => void) => void) | null = null;
let urlSyncReady = initialOpen;

function rememberOpener(): void {
  if (typeof document === 'undefined') return;
  const active = document.activeElement;
  openerElement = active instanceof HTMLElement && active !== document.body
    ? (active.closest('details.pop')?.querySelector<HTMLElement>('summary') ?? active)
    : null;
}

/** Registers the host history-layer flush callback so `&3d=1` lands after `HistoryController.holdLayer()` without microtask racing. */
export function setSnowglobeUrlFlushHook(hook: ((flush: () => void) => void) | null): void { urlFlushHook = hook; }

export function syncRouteSnowglobe(route: SnowglobeRouteState | null): void {
  latestRouteSnapshot = route;
  if (!route) snowglobeRoute.value = null;
  else if (snowglobeOpen.peek()) snowglobeRoute.value = route;
}

export function openSnowglobe(): void {
  if (offlineFixture) return;
  rememberOpener();
  snowglobeGlide.value = null;
  snowglobeOpen.value = true;
}

export function openRouteSnowglobe(route: SnowglobeRouteState): void {
  if (offlineFixture) return;
  rememberOpener();
  snowglobeGlide.value = null;
  latestRouteSnapshot = route;
  snowglobeRoute.value = route;
  snowglobeOpen.value = true;
}

export function closeSnowglobe(fromPopState = false): void {
  if (!snowglobeOpen.peek()) return;
  snowglobeRoute.peek()?.scrub?.(null);
  snowglobeRoute.value = null;
  snowglobeOpen.value = false;
  if (!fromPopState) syncSnowglobeBrowserUrl();
  const target = openerElement;
  openerElement = null;
  if (typeof document !== 'undefined') {
    setTimeout(() => {
      const focusTarget = target?.closest<HTMLDetailsElement>('details:not([open])')?.querySelector<HTMLElement>('summary') ?? target;
      if (focusTarget?.isConnected) { focusTarget.focus({ preventScroll: true }); return; }
      document.querySelector<HTMLElement>('#map .maplibregl-canvas, #topbar summary, #topbar button')?.focus({ preventScroll: true });
    }, 0);
  }
}

export function resetSnowglobeState(): void {
  urlSyncReady = false;
  latestGlideSnapshot = null; latestRouteSnapshot = null;
  openerElement = null; urlFlushHook = null; menuCloser = null;
  snowglobeZoom.value = null; snowglobeRoute.value = null;
  snowglobeGlide.value = null;
  snowglobeOpen.value = false;
}

export function withSnowglobeUrl(urlOrPath: string): string {
  if (!snowglobeOpen.peek() && !/[?&]3d/.test(urlOrPath)) return urlOrPath;
  const hasOrigin = /^https?:\/\//i.test(urlOrPath);
  const rawOrigin = typeof window !== 'undefined' ? window.location?.origin : undefined;
  const base = rawOrigin && /^https?:\/\//i.test(rawOrigin) ? rawOrigin : 'https://windmark.app';
  let u: URL;
  try { u = new URL(urlOrPath, base); } catch { return urlOrPath; }
  strip3d(u.searchParams);
  if (snowglobeOpen.peek()) u.searchParams.set('3d', '1');
  return hasOrigin ? u.href : `${u.pathname}${u.search}${u.hash}`;
}

export function syncSnowglobeBrowserUrl(): void {
  if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function') return;
  const cur = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const next = withSnowglobeUrl(cur);
  if (next !== cur) {
    try { window.history.replaceState(window.history.state, '', next); } catch { /* Safari rate-limit */ }
  }
}

/** Runs immediately after `HistoryController.holdLayer()` so `&3d=1` lands on the pushed layer entry. */
export function flushSnowglobeBrowserUrl(): void {
  urlSyncReady = snowglobeOpen.peek();
  syncSnowglobeBrowserUrl();
}

export function syncSnowglobeFromSearch(search: string): void {
  if (!offlineFixture && opens3d(search)) {
    urlSyncReady = true;
    if (latestRouteSnapshot && !snowglobeRoute.peek()) snowglobeRoute.value = latestRouteSnapshot;
    snowglobeOpen.value = true;
  } else if (snowglobeOpen.peek()) {
    closeSnowglobe(true);
  }
}

let wasSnowglobeOpen = snowglobeOpen.peek();
effect(() => {
  if (!snowglobeOpen.value) {
    wasSnowglobeOpen = false; urlSyncReady = false;
    syncSnowglobeBrowserUrl();
    return;
  }
  if (latestRouteSnapshot && !snowglobeRoute.peek()) snowglobeRoute.value = latestRouteSnapshot;
  if (!wasSnowglobeOpen) {
    wasSnowglobeOpen = true;
    if (urlSyncReady) syncSnowglobeBrowserUrl();
    else if (urlFlushHook) urlFlushHook(() => { if (snowglobeOpen.peek()) flushSnowglobeBrowserUrl(); });
    else queueMicrotask(() => { if (snowglobeOpen.peek()) flushSnowglobeBrowserUrl(); });
    return;
  }
  if (urlSyncReady) syncSnowglobeBrowserUrl();
});

effect(() => {
  if (!glideOpen.value) { latestGlideSnapshot = null; snowglobeGlide.value = null; }
});

function handleGlide3D(payload?: Glide3DPayload | null): void {
  if (offlineFixture) return;
  if (!payload) {
    rememberOpener();
    if (latestGlideSnapshot) snowglobeGlide.value = latestGlideSnapshot;
    snowglobeOpen.value = true;
    return;
  }
  const [at, ground, cfg, mode, to, hit, pick, moveLaunch, setRatio, frameId = null, pending = false] = payload;
  const flight = hit?.flight ?? null;
  const validGround = ground !== null && Number.isFinite(ground) ? ground : null;
  const snap: SnowglobeGlideState = {
    from: { lat: at.lat, lon: at.lon, ...(at.name ? { name: at.name } : {}) },
    groundM: validGround,
    startM: validGround !== null ? validGround + cfg.extraM : null,
    ratio: cfg.ratio,
    settings: cfg,
    mode,
    to: to ?? null,
    arrivalM: flight ? flight.arrival : null,
    distanceM: flight ? flight.distance : null,
    missing: flight ? null : (hit?.missing ?? null),
    path: flight ? flight.path.map(p => ({ lon: p.xy[0]!, lat: p.xy[1]!, altitude: p.altitude, ground: p.ground, distance: p.distance })) : [],
    frameId, pending, pick, moveLaunch, setRatio
  };
  latestGlideSnapshot = snap;
  if (snowglobeOpen.peek()) snowglobeGlide.value = snap;
}

export const snowglobe3D: ((payload?: Glide3DPayload | null) => void) | undefined = offlineFixture ? undefined : handleGlide3D;
