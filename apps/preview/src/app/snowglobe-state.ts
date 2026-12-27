import { effect, signal } from '@preact/signals';
import type { GeoPoint } from '@av/client';
import type { Settings as GlideSettings } from '../features/glide/glide-model';
import type { SpeedSpan, Turnpoint } from '../features/route/route-model';
import { glideOpen } from './exclusive-panels';
import { offlineFixture } from './services';

interface SnowglobeGlideSample {
  readonly lon: number;
  readonly lat: number;
  readonly altitude: number;
  readonly ground: number;
  readonly distance: number;
}

export interface SnowglobeGlideState {
  readonly from: GeoPoint & { readonly name?: string };
  readonly groundM: number | null;
  readonly startM: number | null;
  readonly ratio: number;
  readonly settings: GlideSettings;
  readonly mode: 'Forecast' | 'Still air';
  readonly to: GeoPoint | null;
  readonly arrivalM: number | null;
  readonly distanceM: number | null;
  readonly missing: string | null;
  readonly path: readonly SnowglobeGlideSample[];
  readonly pick?: (at: GeoPoint | null) => unknown;
  readonly moveLaunch?: (at: GeoPoint) => void;
  readonly setRatio?: (ratio: number) => void;
}

interface SnowglobeRouteState {
  readonly points: readonly Turnpoint[];
  readonly cumulative?: readonly number[];
  readonly startMs?: number;
  readonly speedMps: number;
  readonly legSpeedMps?: readonly (number | null)[];
  readonly speedSpans?: readonly SpeedSpan[];
  readonly blockedAtM?: number | null;
  readonly scrub?: (atM: number | null) => void;
}

interface SnowglobeUrlConfig {
  readonly azimuthDeg?: number;
  readonly elevDeg?: number;
  readonly glide?: boolean;
  readonly glideRatio?: number;
  readonly glideFromTol?: boolean;
  readonly glideTo?: GeoPoint | null;
  readonly ridge?: boolean;
  readonly airspace?: boolean;
}

const PARAM_KEYS = ['3d', '3da', '3de', '3dg', '3dtol', '3dt', '3dr', '3das'] as const;

function finiteNum(raw: string | null): number | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

function parseLatLon(raw: string | null): GeoPoint | null {
  if (!raw) return null;
  const parts = raw.split(',');
  if (parts.length !== 2) return null;
  const lat = finiteNum(parts[0] ?? null);
  const lon = finiteNum(parts[1] ?? null);
  if (lat === null || lon === null || Math.abs(lat) > 85 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

export function parseSnowglobeSearch(search: string): SnowglobeUrlConfig | null {
  if (!search) return null;
  const p = new URLSearchParams(search);
  if (p.get('3d') !== '1') return null;
  const az = finiteNum(p.get('3da'));
  const el = finiteNum(p.get('3de'));
  const gr = finiteNum(p.get('3dg'));
  const validGr = gr !== null && gr >= 3 && gr <= 18 ? gr : null;
  const glideTo = parseLatLon(p.get('3dt'));
  const hasGlide = validGr !== null || p.get('3dtol') === '1' || glideTo !== null;
  return {
    ...(az !== null ? { azimuthDeg: ((az % 360) + 360) % 360 } : {}),
    ...(el !== null ? { elevDeg: Math.max(3, Math.min(68, el)) } : {}),
    ...(hasGlide ? { glide: true } : {}),
    ...(validGr !== null ? { glideRatio: validGr } : {}),
    ...(p.get('3dtol') === '1' ? { glideFromTol: true } : {}),
    ...(glideTo ? { glideTo } : {}),
    ...(p.get('3dr') === '1' ? { ridge: true } : {}),
    ...(p.get('3das') === '1' ? { airspace: true } : {})
  };
}

/** Strips `3d*` parameters so `HistoryController`'s URL equality check matches `previewUrl`. */
export function withoutSnowglobeSearch(search: string): string {
  if (!search || !/[?&]3d(?:[aegtr]|tol|as)?=/.test(search)) return search;
  const p = new URLSearchParams(search);
  for (const k of PARAM_KEYS) p.delete(k);
  const next = p.toString();
  return next ? `?${next}` : '';
}

const initialUrlCfg = typeof window !== 'undefined' && !offlineFixture ? parseSnowglobeSearch(window.location.search) : null;

export const snowglobeOpen = signal(initialUrlCfg !== null);
export const snowglobeGlide = signal<SnowglobeGlideState | null>(null);
export const snowglobeRoute = signal<SnowglobeRouteState | null>(null);
export const snowglobeUrlConfig = signal<SnowglobeUrlConfig | null>(initialUrlCfg);
export const snowglobeZoom = signal<((factor: number) => void) | null>(null);

let liveUrlCfg: SnowglobeUrlConfig | null = initialUrlCfg;
let urlSyncReady = initialUrlCfg !== null;
let latestGlideSnapshot: SnowglobeGlideState | null = null;
let latestRouteSnapshot: SnowglobeRouteState | null = null;
let openerElement: HTMLElement | null = null;
let beforeCloseHook: (() => void) | null = null;
let teardownCacheHook: (() => void) | null = null;

function rememberOpener(): void {
  if (typeof document === 'undefined') return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== document.body) {
    openerElement = active.closest('details.pop')?.querySelector<HTMLElement>('summary') ?? active;
  } else {
    openerElement = null;
  }
}

export function setOnBeforeSnowglobeClose(hook: (() => void) | null): void {
  beforeCloseHook = hook;
}

export function setSnowglobeCacheTeardown(hook: (() => void) | null): void {
  teardownCacheHook = hook;
}

export function syncRouteSnowglobe(route: SnowglobeRouteState | null): void {
  latestRouteSnapshot = route;
  if (!route) {
    snowglobeRoute.value = null;
  } else if (snowglobeOpen.peek()) {
    snowglobeRoute.value = route;
  }
}

export function openSnowglobe(): void {
  if (offlineFixture) return;
  rememberOpener();
  snowglobeGlide.value = null;
  snowglobeUrlConfig.value = null;
  liveUrlCfg = null;
  snowglobeOpen.value = true;
}

export function openRouteSnowglobe(route: SnowglobeRouteState): void {
  if (offlineFixture) return;
  rememberOpener();
  snowglobeGlide.value = null;
  snowglobeUrlConfig.value = null;
  liveUrlCfg = null;
  latestRouteSnapshot = route;
  snowglobeRoute.value = route;
  snowglobeOpen.value = true;
}

export function closeSnowglobe(fromPopState = false): void {
  if (!snowglobeOpen.peek()) return;
  beforeCloseHook?.();
  beforeCloseHook = null;
  const route = snowglobeRoute.peek();
  route?.scrub?.(null);
  snowglobeRoute.value = null;
  snowglobeUrlConfig.value = null;
  liveUrlCfg = null;
  snowglobeOpen.value = false;
  teardownCacheHook?.();
  if (!fromPopState) {
    syncSnowglobeBrowserUrl();
  }
  const target = openerElement;
  openerElement = null;
  if (typeof document !== 'undefined') {
    setTimeout(() => {
      const closedDetails = target?.closest<HTMLDetailsElement>('details:not([open])');
      const focusTarget = closedDetails?.querySelector<HTMLElement>('summary') ?? target;
      if (focusTarget?.isConnected) {
        focusTarget.focus({ preventScroll: true });
        return;
      }
      document.querySelector<HTMLElement>('#map .maplibregl-canvas, #topbar summary, #topbar button')?.focus({ preventScroll: true });
    }, 0);
  }
}

export function resetSnowglobeState(): void {
  liveUrlCfg = null;
  urlSyncReady = false;
  latestGlideSnapshot = null;
  latestRouteSnapshot = null;
  openerElement = null;
  beforeCloseHook = null;
  teardownCacheHook?.();
  snowglobeZoom.value = null;
  snowglobeRoute.value = null;
  snowglobeGlide.value = null;
  snowglobeUrlConfig.value = null;
  snowglobeOpen.value = false;
}

export function setSnowglobeLiveUrlConfig(cfg: SnowglobeUrlConfig | null): void {
  liveUrlCfg = cfg;
  if (urlSyncReady) syncSnowglobeBrowserUrl();
}

export function withSnowglobeUrl(urlOrPath: string): string {
  if (!snowglobeOpen.peek() && !/[?&]3d(?:[aegtr]|tol|as)?=/.test(urlOrPath)) return urlOrPath;
  const hasOrigin = /^https?:\/\//i.test(urlOrPath);
  const rawOrigin = typeof window !== 'undefined' ? window.location?.origin : undefined;
  const base = rawOrigin && /^https?:\/\//i.test(rawOrigin) ? rawOrigin : 'https://windmark.app';
  let u: URL;
  try {
    u = new URL(urlOrPath, base);
  } catch {
    return urlOrPath;
  }
  for (const k of PARAM_KEYS) u.searchParams.delete(k);
  if (snowglobeOpen.peek()) {
    u.searchParams.set('3d', '1');
    const c = liveUrlCfg;
    if (c) {
      if (c.azimuthDeg !== undefined && Number.isFinite(c.azimuthDeg)) {
        u.searchParams.set('3da', String(((Math.round(c.azimuthDeg) % 360) + 360) % 360));
      }
      if (c.elevDeg !== undefined && Number.isFinite(c.elevDeg)) {
        u.searchParams.set('3de', String(Math.round(Math.max(3, Math.min(68, c.elevDeg)))));
      }
      if (c.glide) {
        const gr = c.glideRatio !== undefined && Number.isFinite(c.glideRatio) ? c.glideRatio : 8;
        u.searchParams.set('3dg', String(gr));
        if (c.glideFromTol) u.searchParams.set('3dtol', '1');
        if (c.glideTo && Number.isFinite(c.glideTo.lat) && Number.isFinite(c.glideTo.lon)) {
          u.searchParams.set('3dt', `${c.glideTo.lat.toFixed(4)},${c.glideTo.lon.toFixed(4)}`);
        }
      }
      if (c.ridge) u.searchParams.set('3dr', '1');
      if (c.airspace) u.searchParams.set('3das', '1');
    }
  }
  return hasOrigin ? u.href : `${u.pathname}${u.search}${u.hash}`;
}

export function syncSnowglobeBrowserUrl(): void {
  if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function') return;
  const cur = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const next = withSnowglobeUrl(cur);
  if (next !== cur) {
    try {
      window.history.replaceState(window.history.state, '', next);
    } catch {
      /* Safari rate-limit */
    }
  }
}

/** Runs immediately after `HistoryController.holdLayer()` so `&3d=1` lands on the pushed layer entry. */
export function flushSnowglobeBrowserUrl(): void {
  urlSyncReady = snowglobeOpen.peek();
  syncSnowglobeBrowserUrl();
}

export function syncSnowglobeFromSearch(search: string): void {
  const parsed = offlineFixture ? null : parseSnowglobeSearch(search);
  if (parsed) {
    liveUrlCfg = parsed;
    urlSyncReady = true;
    snowglobeUrlConfig.value = parsed;
    if (latestRouteSnapshot && !snowglobeRoute.peek()) {
      snowglobeRoute.value = latestRouteSnapshot;
    }
    snowglobeOpen.value = true;
  } else if (snowglobeOpen.peek()) {
    closeSnowglobe(true);
  }
}

let wasSnowglobeOpen = snowglobeOpen.peek();
effect(() => {
  const open = snowglobeOpen.value;
  if (!open) {
    wasSnowglobeOpen = false;
    urlSyncReady = false;
    liveUrlCfg = null;
    syncSnowglobeBrowserUrl();
    return;
  }
  if (latestRouteSnapshot && !snowglobeRoute.peek()) {
    snowglobeRoute.value = latestRouteSnapshot;
  }
  if (!wasSnowglobeOpen) {
    wasSnowglobeOpen = true;
    if (urlSyncReady) {
      syncSnowglobeBrowserUrl();
    } else {
      queueMicrotask(() => queueMicrotask(() => {
        if (snowglobeOpen.peek()) flushSnowglobeBrowserUrl();
      }));
    }
    return;
  }
  if (urlSyncReady) syncSnowglobeBrowserUrl();
});

effect(() => {
  if (!glideOpen.value) {
    latestGlideSnapshot = null;
    snowglobeGlide.value = null;
  }
});

interface GlideHitLike {
  readonly missing: string;
  readonly flight: {
    readonly arrival: number;
    readonly distance: number;
    readonly path: ReadonlyArray<{ readonly xy: readonly number[]; readonly altitude: number; readonly ground: number; readonly distance: number }>;
  } | null;
}

type Glide3DPayload = readonly [
  at: GeoPoint & { readonly name?: string },
  ground: number | null,
  cfg: GlideSettings,
  mode: 'Forecast' | 'Still air',
  to: GeoPoint | null,
  hit: GlideHitLike | null,
  pick: (pt: GeoPoint | null) => unknown,
  moveLaunch: (pt: GeoPoint) => void,
  setRatio: (ratio: number) => void
];

function handleGlide3D(payload?: Glide3DPayload | null): void {
  if (offlineFixture) return;
  if (!payload) {
    rememberOpener();
    snowglobeUrlConfig.value = null;
    liveUrlCfg = null;
    if (latestGlideSnapshot) snowglobeGlide.value = latestGlideSnapshot;
    snowglobeOpen.value = true;
    return;
  }
  const [at, ground, cfg, mode, to, hit, pick, moveLaunch, setRatio] = payload;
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
    path: flight
      ? flight.path.map(p => ({
        lon: p.xy[0]!,
        lat: p.xy[1]!,
        altitude: p.altitude,
        ground: p.ground,
        distance: p.distance
      }))
      : [],
    pick,
    moveLaunch,
    setRatio
  };
  latestGlideSnapshot = snap;
  if (snowglobeOpen.peek()) {
    snowglobeGlide.value = snap;
  }
}

export const snowglobe3D: ((payload?: Glide3DPayload | null) => void) | undefined = offlineFixture ? undefined : handleGlide3D;
