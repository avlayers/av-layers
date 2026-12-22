import { effect, signal } from '@preact/signals';
import type { GeoPoint } from '@av/client';
import { glideOpen } from './exclusive-panels';

interface SnowglobeGlideSample {
  readonly lon: number;
  readonly lat: number;
  readonly altitude: number;
  readonly ground: number;
  readonly distance: number;
}

export interface SnowglobeGlideState {
  readonly from: GeoPoint & { readonly name?: string };
  readonly startM: number | null;
  readonly ratio: number;
  readonly to: GeoPoint | null;
  readonly arrivalM: number | null;
  readonly distanceM: number | null;
  readonly missing: string | null;
  readonly path: readonly SnowglobeGlideSample[];
  readonly pick?: (at: GeoPoint) => unknown;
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

export function parseSnowglobeSearch(search: string): SnowglobeUrlConfig | null {
  if (!search) return null;
  const p = new URLSearchParams(search);
  if (p.get('3d') !== '1') return null;
  const az = Number(p.get('3da'));
  const el = Number(p.get('3de'));
  const gr = Number(p.get('3dg'));
  const rawTo = p.get('3dt');
  let glideTo: GeoPoint | null = null;
  if (rawTo) {
    const [latS, lonS] = rawTo.split(',');
    const lat = Number(latS), lon = Number(lonS);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      glideTo = { lat, lon };
    }
  }
  const hasGlide = p.has('3dg') || p.get('3dtol') === '1' || glideTo !== null;
  return {
    ...(p.has('3da') && Number.isFinite(az) ? { azimuthDeg: az } : {}),
    ...(p.has('3de') && Number.isFinite(el) ? { elevDeg: el } : {}),
    ...(hasGlide ? { glide: true } : {}),
    ...(p.has('3dg') && Number.isFinite(gr) && gr >= 3 && gr <= 18 ? { glideRatio: gr } : {}),
    ...(p.get('3dtol') === '1' ? { glideFromTol: true } : {}),
    ...(glideTo ? { glideTo } : {}),
    ...(p.get('3dr') === '1' ? { ridge: true } : {}),
    ...(p.get('3das') === '1' ? { airspace: true } : {})
  };
}

const initialUrlCfg = typeof window !== 'undefined' ? parseSnowglobeSearch(window.location.search) : null;

export const snowglobeOpen = signal(initialUrlCfg !== null);
export const snowglobeGlide = signal<SnowglobeGlideState | null>(null);
export const snowglobeUrlConfig = signal<SnowglobeUrlConfig | null>(initialUrlCfg);

let liveUrlCfg: SnowglobeUrlConfig | null = initialUrlCfg;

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
        u.searchParams.set('3de', String(Math.round(c.elevDeg)));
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

export function syncSnowglobeBrowserUrl(): void {
  if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function') return;
  const cur = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const next = withSnowglobeUrl(cur);
  if (next !== cur) {
    window.history.replaceState(window.history.state, '', next);
  }
}

export function syncSnowglobeFromSearch(search: string): void {
  const parsed = parseSnowglobeSearch(search);
  if (parsed) {
    liveUrlCfg = parsed;
    snowglobeUrlConfig.value = parsed;
    snowglobeOpen.value = true;
  } else if (snowglobeOpen.peek()) {
    liveUrlCfg = null;
    snowglobeOpen.value = false;
  }
}

effect(() => {
  if (!snowglobeOpen.value) {
    liveUrlCfg = null;
  }
  syncSnowglobeBrowserUrl();
});

effect(() => {
  if (!glideOpen.value) snowglobeGlide.value = null;
});

interface GlideHitLike {
  readonly missing: string;
  readonly flight: {
    readonly arrival: number;
    readonly distance: number;
    readonly path: ReadonlyArray<{ readonly xy: readonly number[]; readonly altitude: number; readonly ground: number; readonly distance: number }>;
  } | null;
}

export function glide3D(
  at?: (GeoPoint & { readonly name?: string }) | Event | null,
  ground?: number | null,
  cfg?: { readonly extraM: number; readonly ratio: number },
  to?: GeoPoint | null,
  hit?: GlideHitLike | null,
  pick?: (pt: GeoPoint) => unknown
): void {
  if (at === undefined || (at !== null && !('lat' in at))) {
    snowglobeOpen.value = true;
    return;
  }
  if (!at) {
    snowglobeGlide.value = null;
    return;
  }
  const extraM = cfg?.extraM ?? 0;
  const ratio = cfg?.ratio ?? 8;
  const flight = hit?.flight ?? null;
  snowglobeGlide.value = {
    from: { lat: at.lat, lon: at.lon, ...(at.name ? { name: at.name } : {}) },
    startM: ground !== null && ground !== undefined && Number.isFinite(ground) ? ground + extraM : null,
    ratio,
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
    pick
  };
}
