/** Framework-agnostic contract for the shared 3D route explorer and fly-along engine (`@av/route3d`). */

export type Route3DVerdict = 'ok' | 'care' | 'no' | 'unknown';
export type Route3DCameraMode = 'overview' | 'chase' | 'cockpit' | 'stand' | 'free';
export type Route3DQuality = 'low' | 'medium' | 'high';
export type Route3DBasemap = 'satellite' | 'topo';
export type Route3DAirspaceKind = 'ctl' | 'radio' | 'nogo' | 'danger' | 'notice';

/** One forecasted station along the route, evaluated at the pilot's arrival time (all SI units). */
export interface Route3DSample {
  readonly lat: number;
  readonly lon: number;
  /** Distance from launch along route, m. */
  readonly metres: number;
  /** Valid arrival time at this station, epoch ms. */
  readonly timeMs: number;
  readonly groundM: number;
  /** Planned flying altitude, m MSL. */
  readonly altM: number;
  /** Forecasted ground speed for this stretch, m/s (optional; when absent, derived from airspeed + altitude wind). */
  readonly speedMps?: number;
  /** Optional altitude-dependent wind sampler `(altM) => [uEast, vNorth]` in m/s for accurate multi-altitude shear & crab. */
  readonly windAtAlt?: ((altM: number) => readonly [number, number]) | null;
  /** Usable thermal top, m MSL. */
  readonly topM: number;
  /** Condensation level / cumulus base, m MSL. */
  readonly lclM: number;
  /** Thermal climb rate, m/s. */
  readonly climbMps: number;
  /** Wind vector at flying altitude: u east, v north (m/s). */
  readonly windU: number;
  readonly windV: number;
  /** Optional 10 m surface wind vector over terrain: u east, v north (m/s). Falls back to low-altitude wind when omitted. */
  readonly surfaceWindU?: number;
  readonly surfaceWindV?: number;
  readonly gustMps: number;
  /** Vertical wave/convergence motion, m/s (positive = lift). */
  readonly waveW: number;
  /** Fractional cloud cover by band, 0..1. */
  readonly cloudLow: number;
  readonly cloudMid: number;
  readonly cloudHigh: number;
  readonly cloudTotal: number;
  /** Convective available potential energy, J/kg. */
  readonly cape: number;
  /** Precipitation rate, mm/h. */
  readonly precipRate: number;
  /** 0 none, 1 dry lightning, 2 storm, 3 active lightning storm. */
  readonly stormLevel: number;
  /** Top of valley fog / ground stratus, m MSL, or null when none. */
  readonly fogTopM: number | null;
  readonly visibilityM: number | null;
  readonly tempC: number | null;
  readonly dewpointC: number | null;
  readonly verdict: Route3DVerdict;
  readonly reason?: string | null;
}

export interface Route3DTurnpoint {
  readonly id: string;
  readonly index: number;
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  readonly metres: number;
  readonly timeMs: number;
  readonly groundM: number;
  readonly verdict: Route3DVerdict;
  readonly clockLabel: string;
  readonly distLabel: string;
}

export interface Route3DAirspaceZone {
  readonly id: string;
  readonly name: string;
  readonly kind: Route3DAirspaceKind;
  readonly floorM: number;
  readonly ceilingM: number;
  readonly floorAgl: boolean;
  /** Outer rings as `[lon, lat]` pairs in degrees. */
  readonly rings: readonly (readonly (readonly [lon: number, lat: number])[])[];
}

export interface Route3DLandmark {
  readonly id: string;
  readonly name: string;
  readonly sub: string;
  readonly kind: 'peak' | 'launch' | 'valley' | 'lake' | 'town';
  readonly lat: number;
  readonly lon: number;
  readonly elevM: number;
  /** Optional forecasted Top-of-Lift at this peak/launch, m MSL (renders a subtle horizontal TOL circle when present). */
  readonly topM?: number | null;
  /** Optional forecasted thermal climb rate at this peak/launch, m/s. */
  readonly climbMps?: number | null;
  readonly verdict?: Route3DVerdict;
  readonly priority?: number;
}

/** One clickable stop on the Pop-Around exploration rail (Overview, Turnpoints, Crux/Warnings). */
export interface Route3DAnchor {
  readonly id: string;
  readonly kind: 'overview' | 'start' | 'turnpoint' | 'goal' | 'hazard';
  readonly label: string;
  readonly sub: string;
  readonly metres: number;
  readonly tone: Route3DVerdict;
}

/** Satellite tiles: `{z}/{x}/{y}` template, tile edge in px and deepest zoom served. */
export interface Route3DImagery {
  readonly url: string;
  readonly size: 256 | 512;
  readonly deepest: number;
}

/** Host-supplied palette and tile/offline sources (keeps `@av/route3d` free of app look tokens). */
interface Route3DTheme {
  readonly isDark: boolean;
  readonly verdict: Readonly<Record<Route3DVerdict, string>>;
  readonly airspace: Readonly<Record<Route3DAirspaceKind, string>>;
  /** Terrarium height tiles, 512 px, `{z}/{x}/{y}` template: the URL the host's 2D map reads, so the HTTP cache answers. */
  readonly heightTiles: string;
  /** The host's satellite tiles, as its 2D map reads them; null draws topo. */
  readonly imagery: Route3DImagery | null;
  /** Offline / demo elevation sampler when online DEM tiles are unavailable, m MSL. */
  readonly fallbackElevationAt?: ((lat: number, lon: number) => number | null) | null;
  readonly online: boolean;
  readonly basemap: Route3DBasemap;
}

interface Route3DLayers {
  readonly clouds: boolean;
  readonly rain: boolean;
  readonly wind: boolean;
  readonly lift?: boolean;
  readonly airspace: boolean;
  readonly ribbon: boolean;
  readonly labels: boolean;
}

export interface Route3DGlideSample {
  readonly lat: number;
  readonly lon: number;
  readonly altM: number;
  readonly groundM: number;
}

/** Optional geo-referenced canvas draped directly over the 3D terrain mesh (e.g. V2 glide reach shading & contours). */
export interface Route3DGroundOverlay {
  readonly key: string;
  /** `[westLon, southLat, eastLon, northLat]` in degrees. */
  readonly bounds: readonly [west: number, south: number, east: number, north: number];
  readonly canvas: HTMLCanvasElement;
}

export interface Route3DData {
  /** 'route' (default when >= 2 turnpoints) or 'point' (single launch/point 30 km basin with full-day 4D playback). */
  readonly mode?: 'route' | 'point';
  /** Stable key identifying geometry so camera only re-frames when the route or point itself changes. */
  readonly routeKey: string;
  readonly totalMetres: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly launchDwellS?: number;
  /** Exact sawtooth flight profile `[metres, altM]` (thermal climbs + glides) when supplied by the planner. */
  readonly way?: readonly (readonly [metres: number, altM: number])[];
  /** Pilot cruise airspeed in still air, m/s (used for wind-triangle crab & altitude-wind ground speed). */
  readonly airspeedMps?: number;
  /** Wind speed display unit for 3D wind arrow speed labels (e.g. 'mph', 'kt', 'km/h', 'm/s'). */
  readonly windUnit?: string | null;
  /** Height display unit for TOL circle height readouts ('ft' | 'm'). Defaults to 'm'. */
  readonly heightUnit?: 'ft' | 'm' | null;
  /** Height reference for TOL circle readouts ('agl' | 'msl'). Defaults to 'msl'. */
  readonly heightRef?: 'agl' | 'msl' | null;
  readonly turnpoints: readonly Route3DTurnpoint[];
  readonly samples: readonly Route3DSample[];
  /** Optional 3D glide path ribbon (for point/launch glide clearance checks). */
  readonly glidePath?: readonly Route3DGlideSample[];
  /** Optional colour for glide ribbon (reachable vs short). */
  readonly glideColor?: string;
  /** Optional terrain-draped canvas overlay (e.g. V2 glide reach shading & height contours). */
  readonly groundOverlay?: Route3DGroundOverlay | null;
  readonly airspace: readonly Route3DAirspaceZone[];
  readonly landmarks: readonly Route3DLandmark[];
  readonly anchors: readonly Route3DAnchor[];
  readonly theme: Route3DTheme;
  readonly layers: Route3DLayers;
  /** Honest data gap notice (e.g. "Cloud data missing" or "Offline"), null when complete. */
  readonly lacks?: string | null;
}

export interface Route3DViewState {
  /** Current pilot position along route, m (0..totalMetres). */
  readonly metres: number;
  readonly playing: boolean;
  /** Playback speed multiplier (1, 16, 32, 64, 128). */
  readonly speedX: number;
  readonly cameraMode: Route3DCameraMode;
  readonly quality: Route3DQuality;
  readonly reducedMotion: boolean;
  /** Safe padding inside canvas so camera & labels keep clear of host panes/buttons, px. */
  readonly padding?: { readonly top?: number; readonly right?: number; readonly bottom?: number; readonly left?: number };
}

interface Route3DCameraSnapshot {
  readonly mode: Route3DCameraMode;
  readonly northDeg: number;
  readonly middleLat: number;
  readonly middleLon: number;
}

interface Route3DPerfStats {
  readonly fps: number;
  readonly frameMs: number;
  readonly quality: Route3DQuality;
}

export interface Route3DTelemetry {
  readonly timeMs: number;
  readonly metres: number;
  readonly altM: number;
  readonly groundM: number;
  readonly aglM: number;
  readonly groundSpeedMps: number;
  readonly headingDeg: number;
  readonly courseDeg: number;
  readonly varioMps: number;
  readonly windSpeedMps: number;
  readonly windFromDeg: number;
  readonly phase: 'dwell' | 'thermal' | 'glide' | 'wave' | 'approach' | 'point';
  readonly verdict: Route3DVerdict;
}

export interface Route3DCallbacks {
  readonly onMetresChange?: (metres: number, timeMs: number) => void;
  readonly onTelemetry?: (snapshot: Route3DTelemetry) => void;
  readonly onPlayingChange?: (playing: boolean) => void;
  readonly onCameraChange?: (snapshot: Route3DCameraSnapshot) => void;
  readonly onAnchorClick?: (anchorId: string, metres: number) => void;
  readonly onLandmarkClick?: (landmark: Route3DLandmark) => void;
  readonly onTerrainTap?: (lat: number, lon: number) => void;
  readonly onPerf?: (stats: Route3DPerfStats) => void;
  readonly onError?: (reason: string) => void;
}

export interface Route3DJumpTarget {
  readonly metres?: number;
  readonly mode?: Route3DCameraMode;
  readonly lat?: number;
  readonly lon?: number;
  readonly elevM?: number;
  readonly yawDeg?: number;
}

export interface Route3DController {
  readonly works3d: boolean;
  updateData(data: Route3DData): void;
  setState(patch: Partial<Route3DViewState>): void;
  jumpTo(target: Route3DJumpTarget): void;
  focusPilot(): void;
  resetNorth(): void;
  zoomBy(factor: number): void;
  stepCamera(dxPx: number, dyPx: number): void;
  resize(): void;
  dispose(): void;
}

export const ROUTE3D_SPEEDS = [1, 16, 32, 64, 128] as const;

export const ROUTE3D_QUALITIES: readonly (readonly [Route3DQuality, string])[] = [
  ['low', 'Lite'],
  ['medium', 'Med'],
  ['high', 'High']
];

export const ROUTE3D_ROUTE_MODES: readonly (readonly [Route3DCameraMode, string])[] = [
  ['overview', 'Overview'],
  ['chase', 'Follow'],
  ['cockpit', 'Cockpit']
];

export const ROUTE3D_COMPACT_ROUTE_MODES: readonly (readonly [Route3DCameraMode, string])[] = [
  ['overview', 'Over'],
  ['chase', 'Follow'],
  ['cockpit', 'POV']
];

export const ROUTE3D_POINT_MODES: readonly (readonly [Route3DCameraMode, string])[] = [
  ['overview', 'Orbit'],
  ['stand', 'Launch'],
  ['chase', 'Aloft']
];

type Route3DVarioTone = 'up' | 'down' | 'flat';

export function varioToneOf(mps: number): Route3DVarioTone {
  if (mps >= 0.2) return 'up';
  if (mps <= -0.2) return 'down';
  return 'flat';
}

export const DEFAULT_ROUTE3D_THEME: Omit<Route3DTheme, 'heightTiles' | 'imagery'> = {
  isDark: false,
  verdict: {
    ok: '#22c55e',
    care: '#f59e0b',
    no: '#ef4444',
    unknown: '#94a3b8'
  },
  airspace: {
    ctl: '#3b82f6',
    radio: '#0ea5e9',
    nogo: '#ef4444',
    danger: '#f97316',
    notice: '#a855f7'
  },
  online: true,
  basemap: 'satellite'
};
