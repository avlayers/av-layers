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
  readonly pick?: (at: GeoPoint) => unknown;
  readonly moveLaunch?: (at: GeoPoint) => void;
}

interface SnowglobeRouteState {
  readonly points: readonly Turnpoint[];
  readonly cumulative?: readonly number[];
  readonly startMs?: number;
  readonly speedMps: number;
  readonly legSpeedMps?: readonly (number | null)[];
  readonly speedSpans?: readonly SpeedSpan[];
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
  const glideTo = parseLatLon(p.get('3dt'));
  const hasGlide = gr !== null || p.get('3dtol') === '1' || glideTo !== null;
  return {
    ...(az !== null ? { azimuthDeg: ((az % 360) + 360) % 360 } : {}),
    ...(el !== null ? { elevDeg: Math.max(3, Math.min(68, el)) } : {}),
    ...(hasGlide ? { glide: true } : {}),
    ...(gr !== null && gr >= 3 && gr <= 18 ? { glideRatio: gr } : {}),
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
let latestGlideSnapshot: SnowglobeGlideState | null = null;
let openerElement: HTMLElement | null = null;
let historyPushedOnOpen = false;

function rememberOpener(): void {
  if (typeof document === 'undefined') return;
  const active = document.activeElement;
  openerElement = active instanceof HTMLElement && active !== document.body ? active : null;
}

export function openSnowglobe(): void {
  if (offlineFixture) return;
  rememberOpener();
  snowglobeGlide.value = null;
  openWithHistoryPush();
}

export function openRouteSnowglobe(route: SnowglobeRouteState): void {
  if (offlineFixture) return;
  rememberOpener();
  snowglobeGlide.value = null;
  snowglobeRoute.value = route;
  openWithHistoryPush();
}

export function closeSnowglobe(fromPopState = false): void {
  if (!snowglobeOpen.peek()) return;
  const route = snowglobeRoute.peek();
  route?.scrub?.(null);
  snowglobeRoute.value = null;
  snowglobeOpen.value = false;
  liveUrlCfg = null;
  if (!fromPopState && historyPushedOnOpen && typeof window !== 'undefined' && typeof window.history?.back === 'function') {
    historyPushedOnOpen = false;
    syncSnowglobeBrowserUrl();
  } else {
    historyPushedOnOpen = false;
    syncSnowglobeBrowserUrl();
  }
  const target = openerElement;
  openerElement = null;
  if (target) {
    queueMicrotask(() => {
      if (target.isConnected) target.focus({ preventScroll: true });
    });
  }
}

export function resetSnowglobeState(): void {
  liveUrlCfg = null;
  latestGlideSnapshot = null;
  openerElement = null;
  historyPushedOnOpen = false;
  snowglobeZoom.value = null;
  snowglobeRoute.value = null;
  snowglobeGlide.value = null;
  snowglobeUrlConfig.value = null;
  snowglobeOpen.value = false;
}

let suppressUrlEffect = false;

function openWithHistoryPush(): void {
  const alreadyOpen = snowglobeOpen.peek();
  const prevUrl = typeof window !== 'undefined'
    ? `${window.location.pathname}${window.location.search}${window.location.hash}`
    : '';
  suppressUrlEffect = true;
  snowglobeOpen.value = true;
  suppressUrlEffect = false;
  if (!alreadyOpen && typeof window !== 'undefined' && typeof window.history?.pushState === 'function') {
    const next = withSnowglobeUrl(prevUrl);
    if (next !== prevUrl) {
      try {
        window.history.pushState(window.history.state, '', next);
        historyPushedOnOpen = true;
        return;
      } catch {
        /* Safari rate-limit */
      }
    }
  }
  syncSnowglobeBrowserUrl();
}

export function setSnowglobeLiveUrlConfig(cfg: SnowglobeUrlConfig | null): void {
  liveUrlCfg = cfg;
  syncSnowglobeBrowserUrl();
}

export function withSnowglobeUrl(urlOrPath: string): string {
  if (!snowglobeOpen.peek() && !/[?&]3d(?:[aegtr]|tol|as)?=/.test(urlOrPath)) return urlOrPath;
  const hasOrigin = /^https?:\/\//i.test(urlOrPath);
  const rawOrigin = typeof window !== 'undefined' ? window.location?.origin : undefined;
  const base = rawOrigin && /^https?:\/\//i.test(rawOrigin) ? rawOrigin : 'https://windmark.app';
  const u = new URL(urlOrPath, base);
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
        u.searchParams.set('3dg', String(c.glideRatio ?? 8));
        if (c.glideFromTol) u.searchParams.set('3dtol', '1');
        if (c.glideTo) {
          u.searchParams.set('3dt', `${c.glideTo.lat.toFixed(4)},${c.glideTo.lon.toFixed(4)}`);
        }
      }
      if (c.ridge) u.searchParams.set('3dr', '1');
      if (c.airspace) u.searchParams.set('3das', '1');
    }
  }
  return hasOrigin ? u.href : `${u.pathname}${u.search}${u.hash}`;
}

function syncSnowglobeBrowserUrl(): void {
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

export function syncSnowglobeFromSearch(search: string): void {
  const parsed = offlineFixture ? null : parseSnowglobeSearch(search);
  if (parsed) {
    liveUrlCfg = parsed;
    snowglobeUrlConfig.value = parsed;
    snowglobeOpen.value = true;
  } else if (snowglobeOpen.peek()) {
    closeSnowglobe(true);
  }
}

effect(() => {
  if (!snowglobeOpen.value) {
    liveUrlCfg = null;
  }
  if (!suppressUrlEffect) {
    syncSnowglobeBrowserUrl();
  }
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
  pick: (pt: GeoPoint) => unknown,
  moveLaunch: (pt: GeoPoint) => void
];

function handleGlide3D(payload?: Glide3DPayload | null): void {
  if (offlineFixture) return;
  if (!payload) {
    rememberOpener();
    if (latestGlideSnapshot) snowglobeGlide.value = latestGlideSnapshot;
    openWithHistoryPush();
    return;
  }
  const [at, ground, cfg, mode, to, hit, pick, moveLaunch] = payload;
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
    moveLaunch
  };
  latestGlideSnapshot = snap;
  if (snowglobeOpen.peek()) {
    snowglobeGlide.value = snap;
  }
}

export const snowglobe3D: ((payload?: Glide3DPayload | null) => void) | undefined = offlineFixture ? undefined : handleGlide3D;
