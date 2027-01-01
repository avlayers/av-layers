/** Framework-agnostic contract for the shared 3D route explorer and fly-along engine (`@av/route3d`). */

/** `nolift` is safe air without a climb; `unknown` lacks a forecast. */
export type Route3DVerdict = 'ok' | 'care' | 'no' | 'nolift' | 'unknown';
export type Route3DCameraMode = 'overview' | 'chase' | 'cockpit' | 'stand' | 'free';
/** `off` draws plain sky and ground, without the atmosphere and its clouds. */
export type Route3DQuality = 'off' | 'low' | 'medium' | 'high';
export type Route3DBasemap = 'satellite' | 'topo';
export type Route3DAirspaceKind = 'ctl' | 'radio' | 'nogo' | 'danger' | 'notice';

/** One forecasted station along the route at the pilot's arrival time (SI units). Null where the forecast has no value. */
export interface Route3DSample {
  readonly lat: number;
  readonly lon: number;
  /** Distance from launch along route, m. */
  readonly metres: number;
  /** The planner's time at this station, epoch ms, which the fly-along's clock follows; at the first, the wing sets off after its launch dwell. */
  readonly timeMs: number;
  readonly groundM: number;
  /** Planned flying altitude, m MSL. */
  readonly altM: number;
  /** The planner's ground speed on this stretch, m/s; left out where the planner has none. */
  readonly speedMps?: number;
  /** Wind `(altM) => [uEast, vNorth]` m/s at a height; null where the forecast has none there. */
  readonly windAtAlt?: ((altM: number) => readonly [number, number] | null) | null;
  /** Inputs of windAtAlt so a change away from the selected altitude redraws the field. */
  readonly windProfile?: readonly (number | null)[];
  /** Usable thermal top, m MSL. */
  readonly topM: number | null;
  /** Cumulus base, m MSL; null without cumulus. */
  readonly lclM: number | null;
  /** Base of the lowest cloud, m MSL. Low cover without one draws no cloud. */
  readonly lowBaseM: number | null;
  /** Thermal climb rate, m/s. */
  readonly climbMps: number | null;
  /** Wind at flying altitude: u east, v north, m/s. */
  readonly windU: number | null;
  readonly windV: number | null;
  /** Wind at the ground: u east, v north, m/s. Left out at a place, whose `windU` and `windV` it is. */
  readonly groundWind?: readonly [number, number] | null;
  /** Gust at the ground, m/s. */
  readonly gustMps?: number | null;
  /** Vertical wave/convergence motion, m/s (positive = lift). */
  readonly waveW: number;
  /** Fractional cloud cover by band, 0..1. */
  readonly cloudLow: number | null;
  readonly cloudMid: number | null;
  readonly cloudHigh: number | null;
  /** Convective available potential energy, J/kg. */
  readonly cape: number | null;
  /** Precipitation rate, mm/h. */
  readonly precipRate: number | null;
  /** 0 none, 1 dry lightning, 2 storm, 3 active lightning storm. */
  readonly stormLevel: number | null;
  /** Top of fog, m MSL; null without fog. A top at the ground draws the thinnest layer. */
  readonly fogTopM: number | null;
  readonly visibilityM: number | null;
  readonly verdict: Route3DVerdict;
  readonly reason?: string | null;
}

export interface Route3DTurnpoint {
  readonly id: string;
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
  readonly ceilingAgl: boolean;
  /** Outer rings as `[lon, lat]` pairs in degrees. */
  readonly rings: readonly (readonly (readonly [lon: number, lat: number])[])[];
}

export interface Route3DLandmark {
  readonly id: string;
  readonly name: string;
  readonly sub: string;
  readonly kind: 'peak' | 'launch' | 'town';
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

/** Host text and colours, so 3D readouts match the app's 2D map. */
export interface Route3DFormat {
  /** Changes whenever any function below would return something else. */
  readonly key: string;
  /** Wind speed number in the pilot's unit. */
  readonly wind: (mps: number) => string;
  /** Gust number in the pilot's unit. */
  readonly gust: (mps: number) => string;
  /** Top-of-lift text with unit, over the ground or the sea as the pilot chose. */
  readonly top: (topM: number, groundM: number) => string;
  /** Wind speed colour (CSS). */
  readonly windColour: (mps: number) => string;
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
  /** The wing's airspeed in still air, m/s: its crab, and its glide ratio in the wind flown. */
  readonly airspeedMps?: number;
  /** Airspeed that the samples' `speedMps` were planned at, m/s; left out where it varies. */
  readonly planAirspeedMps?: number;
  /** Sink of the pilot's wing in still air, m/s. */
  readonly sinkMps?: number;
  /** Where headwind stops the wing, m from the start: no clock runs past it, and the fly-along turns back there. */
  readonly reachM?: number | null;
  /** No clock past the launch: the planner has no arrival times. */
  readonly untimed?: boolean;
  readonly format: Route3DFormat;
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
  /** Coverage notice independent of the forecast and terrain. */
  readonly airspaceLack?: string | null;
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

export interface Route3DTelemetry {
  /** Null past `reachM`. */
  readonly timeMs: number | null;
  readonly metres: number;
  readonly altM: number;
  readonly groundM: number;
  readonly aglM: number;
  readonly groundSpeedMps: number;
  readonly headingDeg: number;
  readonly courseDeg: number;
  /** Forecast climb at a place, m/s; null on a flight or without one. */
  readonly varioMps: number | null;
  /** Distance over the ground for each metre the wing sinks; null in a climb or for an unknown wing. */
  readonly glideRatio: number | null;
  readonly windSpeedMps: number | null;
  readonly windFromDeg: number | null;
  readonly gustMps?: number | null;
  readonly phase: 'dwell' | 'thermal' | 'glide' | 'wave' | 'approach' | 'point';
  readonly verdict: Route3DVerdict;
}

/** Partial when ground is drawn but missing beneath some ground-relative airspace. */
export type Route3DGround = 'loading' | 'absent' | 'partial' | 'ready';

export interface Route3DCallbacks {
  readonly onMetresChange?: (metres: number, timeMs: number | null) => void;
  readonly onTelemetry?: (snapshot: Route3DTelemetry) => void;
  readonly onPlayingChange?: (playing: boolean) => void;
  readonly onCameraChange?: (snapshot: Route3DCameraSnapshot) => void;
  readonly onAnchorClick?: (anchorId: string, metres: number) => void;
  readonly onLandmarkClick?: (landmark: Route3DLandmark) => void;
  readonly onTerrainTap?: (lat: number, lon: number) => void;
  readonly onError?: (reason: string) => void;
  /** Once, after the first frame: ground fills the view, sharp round the place, or its tiles took too long. */
  readonly onDrawn?: () => void;
  /** Coverage for the current location, reset when the viewer moves. */
  readonly onGround?: (ground: Route3DGround) => void;
}

export interface Route3DJumpTarget {
  readonly metres?: number;
  readonly mode?: Route3DCameraMode;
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

const ROUTE3D_SPEEDS = [1, 16, 32, 64, 128] as const;

/** The playback speed after `speedX`, round to the slowest. */
export function nextSpeed(speedX: number): number {
  return ROUTE3D_SPEEDS[(ROUTE3D_SPEEDS.indexOf(speedX as (typeof ROUTE3D_SPEEDS)[number]) + 1) % ROUTE3D_SPEEDS.length]!;
}

const SOFTWARE_GL = /swiftshader|llvmpipe|softpipe|software|basic render/i;
let softwareGl: boolean | undefined;
/** Whether the CPU draws WebGL here, where the atmosphere takes a minute to prepare. */
function isSoftwareGl(): boolean {
  const gl = document.createElement('canvas').getContext('webgl2');
  const info = gl?.getExtension('WEBGL_debug_renderer_info');
  const name = gl?.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) as string | undefined;
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  return (softwareGl = SOFTWARE_GL.test(name ?? ''));
}
/** The quality this device opens with. */
export function defaultQuality(): Route3DQuality {
  if (typeof document === 'undefined') return 'medium';
  if (softwareGl ?? isSoftwareGl()) return 'off';
  return window.matchMedia?.('(pointer: coarse)').matches ? 'low' : 'medium';
}

/** The playhead's distance between two hours of a place's day. */
export const HOUR_METRES = 100;

export const ROUTE3D_QUALITIES: readonly (readonly [Route3DQuality, string])[] = [
  ['off', 'Off'],
  ['low', 'Lite'],
  ['medium', 'Med'],
  ['high', 'High']
];

export const DEFAULT_ROUTE3D_THEME: Omit<Route3DTheme, 'heightTiles' | 'imagery'> = {
  verdict: {
    ok: '#22c55e',
    care: '#f59e0b',
    no: '#ef4444',
    nolift: '#8a94a3',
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

/** A station the forecast has nothing for. */
export function emptySample(lat: number, lon: number, groundM: number, timeMs: number): Route3DSample {
  return {
    lat, lon, groundM, timeMs,
    metres: 0,
    altM: groundM,
    topM: null,
    lclM: null,
    lowBaseM: null,
    climbMps: null,
    windU: null,
    windV: null,
    waveW: 0,
    cloudLow: null,
    cloudMid: null,
    cloudHigh: null,
    cape: null,
    precipRate: null,
    stormLevel: null,
    fogTopM: null,
    visibilityM: null,
    verdict: 'unknown'
  };
}

/** The ground, turnpoints and airspace of a route that has no forecast, or none yet. */
export function routeGround(
  d: Pick<Route3DData, 'routeKey' | 'totalMetres' | 'startMs' | 'format' | 'turnpoints' | 'airspace' | 'landmarks' | 'theme' | 'lacks' | 'airspaceLack'>
): Route3DData {
  const mid = d.turnpoints[Math.floor(d.turnpoints.length / 2)]!;
  return {
    ...d,
    mode: 'point',
    routeKey: `${d.routeKey}:ground`,
    endMs: d.startMs,
    samples: [emptySample(mid.lat, mid.lon, mid.groundM, d.startMs)],
    anchors: [],
    layers: { clouds: false, rain: false, wind: false, airspace: true, ribbon: false, labels: true }
  };
}

/** The two hosts retain immutable borders across draws. Hash degrees at centimetre precision. */
const ringKeys = new WeakMap<Route3DAirspaceZone['rings'], number>();
function ringsKey(rings: Route3DAirspaceZone['rings']): number {
  const held = ringKeys.get(rings);
  if (held !== undefined) return held;
  let key = rings.length;
  for (const ring of rings) {
    key = Math.imul(key ^ ring.length, 0x01000193);
    for (const [lon, lat] of ring) {
      key = Math.imul(key ^ Math.round(lon * 1e7), 0x01000193);
      key = Math.imul(key ^ Math.round(lat * 1e7), 0x01000193);
    }
  }
  ringKeys.set(rings, key);
  return key;
}

/** Content key of `data`: hosts call `updateData` only when it changes, so forecast arrival and model switches redraw. */
export function dataKey(d: Route3DData): string {
  let h = 0x811c9dc5;
  const word = (x: number) => {
    h = Math.imul(h ^ x, 0x01000193);
  };
  const num = (v: number | null | undefined) => {
    if (v === null || v === undefined || !Number.isFinite(v)) return word(0x7fffffff);
    const x = Math.round(v * 1000);
    word(x | 0);
    word((x / 4_294_967_296) | 0);
  };
  const str = (v: string | null | undefined) => {
    if (v === null || v === undefined) return word(0x7ffffffe);
    for (let i = 0; i < v.length; i++) word(v.charCodeAt(i));
    word(v.length);
  };
  const { theme, layers } = d;
  const any = (v: unknown): void => {
    if (typeof v === 'string') str(v);
    else if (typeof v === 'number') num(v);
    else if (typeof v === 'boolean') word(v ? 1 : 2);
    else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        str(k);
        any(x);
      }
    } else word(3);
  };
  // Theme by value, tiles and imagery included; functions skip.
  any(theme);
  any(layers);
  for (const v of [d.mode, d.routeKey, d.lacks, d.format.key, d.glideColor, d.groundOverlay?.key]) str(v);
  for (const v of [d.totalMetres, d.startMs, d.endMs, d.launchDwellS, d.airspeedMps, d.planAirspeedMps, d.sinkMps, d.reachM ?? null, +!!d.untimed]) num(v);
  for (const s of d.samples) {
    for (const v of [s.lat, s.lon, s.metres, s.timeMs, s.groundM, s.altM, s.speedMps, s.topM, s.lclM, s.lowBaseM, s.climbMps]) num(v);
    for (const v of [s.windU, s.windV, s.groundWind?.[0], s.groundWind?.[1], s.gustMps, s.waveW, s.cloudLow, s.cloudMid, s.cloudHigh, s.cape, s.precipRate]) num(v);
    for (const v of [s.stormLevel, s.fogTopM, s.visibilityM]) num(v);
    if (s.windProfile) for (const v of s.windProfile) num(v);
    const aloft = s.windAtAlt?.(s.altM);
    num(aloft?.[0]);
    num(aloft?.[1]);
    str(s.verdict);
    str(s.reason);
  }
  for (const t of d.turnpoints) {
    for (const v of [t.lat, t.lon, t.metres, t.timeMs, t.groundM]) num(v);
    for (const v of [t.id, t.name, t.verdict, t.clockLabel, t.distLabel]) str(v);
  }
  for (const a of d.anchors) {
    num(a.metres);
    for (const v of [a.id, a.kind, a.label, a.sub, a.tone]) str(v);
  }
  for (const l of d.landmarks) {
    for (const v of [l.lat, l.lon, l.elevM, l.topM, l.climbMps, l.priority]) num(v);
    for (const v of [l.id, l.name, l.sub, l.kind, l.verdict]) str(v);
  }
  for (const z of d.airspace) {
    num(z.floorM);
    num(z.ceilingM);
    word(+z.floorAgl);
    word(+z.ceilingAgl);
    word(ringsKey(z.rings));
    for (const v of [z.id, z.name, z.kind]) str(v);
  }
  for (const [m, z] of d.way ?? []) {
    num(m);
    num(z);
  }
  for (const g of d.glidePath ?? []) for (const v of [g.lat, g.lon, g.altM, g.groundM]) num(v);
  return (h >>> 0).toString(36);
}
