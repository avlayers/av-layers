import { DAY_MS } from './time.js';
import { solarPosition } from '@av/solar';
import { MIN_CEILING_M, MAX_CEILING_M, MIN_FLIGHT_LEVEL, MAX_FLIGHT_LEVEL, MAX_DIAGNOSTIC_WIND_KMH, MAX_ROUTE_M } from './route-limits.ts';
import { FAI_MIN_SHARE } from './fai.ts';
import { XC_POLARS, XC_ROUTE_MODES, type XcPolarId, type XcRouteMode, type XcShapeMode, type XcWindowMode } from './layers.ts';
import { solarDayIndex, solarDayWindow } from './xc-day.ts';
import * as z from './zod.ts';

export { type XcRouteMode, type XcShapeMode, type XcWindowMode };

export function cleanOriginName(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = [...raw.trim().replace(/[\u0000-\u001f\u007f]/g, '')].slice(0, 64).join('');
  return cleaned || undefined;
}

export const XC_QUERY_MODES = ['auto', ...XC_ROUTE_MODES] as const;
export type XcQueryMode = (typeof XC_QUERY_MODES)[number];

export { XC_MULTIPLIERS } from './fai.ts';

/** Published 28% FAI minimum leg share for scoring, and 28.5% planning floor leaving cylinder-tangent margin. */
export const FAI_SCORE_MIN_LEG_SHARE = FAI_MIN_SHARE;
export const FAI_MIN_LEG_SHARE = 0.285;
export const FLAT_MIN_LEG_SHARE = 0.15;

const POLYLINE_MARGIN_M = 5000;
/** Maximum suggested task length (m), staying strictly within Route Planner's 500 km `MAX_ROUTE_M` and polyline guard. */
export const MAX_SUGGESTED_ROUTE_M = MAX_ROUTE_M - POLYLINE_MARGIN_M;

/** Response size cap (1 MiB, matching docs/serving-budgets.md JSON product cap). */
export const MAX_XC_RESPONSE_BYTES = 1024 * 1024;

const num = z.number(), str = z.string(), bool = z.boolean();
const opt = z.optional, nul = z.nullable, arr = z.array, obj = z.object;
const rng = (a: number, b: number) => num.check(z.gte(a), z.lte(b));
const latLon = { lat: rng(-90, 90), lon: rng(-180, 180) };
const nonNeg = num.check(z.gte(0));
const posNum = num.check(z.gt(0));
const idStr = str.check(z.minLength(1), z.maxLength(128));
const modeEn = z.enum(XC_ROUTE_MODES);

export interface XcTurnpoint {
  readonly lat: number;
  readonly lon: number;
  readonly name?: string;
  readonly groundM?: number | null;
}

export interface SuggestedXcRoute {
  readonly mode: XcRouteMode;
  readonly closed: boolean;
  readonly distanceKm: number;
  readonly xcMultiplier: number;
  readonly xcPoints: number;
  /** Per-flown-leg distance shares (`length === turnpoints.length - 1`). */
  readonly legShares: readonly number[];
  /** Per-leg achieved cruise ground speeds (km/h) from exact trajectory integration, preserving wind asymmetry in Route Planner. */
  readonly legSpeedsKmh?: readonly number[];
  /** Stationary thermal climb-out time (s) over launch from `startTime` before Leg 1 cruise begins. */
  readonly launchDwellSeconds?: number;
  readonly startFrame: string;
  readonly startTime: string;
  readonly arrivalTime: string;
  readonly durationMinutes: number;
  readonly averageSpeedKmh: number;
  readonly cruxClearanceM: number;
  readonly meanClimbMps: number;
  readonly robustLate30m: boolean;
  readonly domainClipped: boolean;
  /** Set when the trajectory crosses conditional `danger` airspace within its vertical bounds. */
  readonly dangerAirspace?: boolean;
  /** Set when the trajectory crosses relaxed wind-only model hazard cells. */
  readonly windAdvisory?: boolean;
  readonly turnpoints: readonly XcTurnpoint[];
}

const UNFLYABLE_REASONS = ['hazard', 'unavailable', 'no-lift', 'outside-domain', 'no-daylight'] as const;
export type UnflyableReason = (typeof UNFLYABLE_REASONS)[number];

export const controlledAirspaceSchema = opt(z.literal('include'));

/** Closed contract enum of empty-route causes; adding a cause requires client-before-API cutover (like `UNFLYABLE_REASONS`). */
export const UNFLYABLE_CAUSES = [
  'airspace-surface', 'airspace-ceiling', 'storm', 'rain', 'low-cloud',
  'gusts', 'wind-aloft', 'hazard', 'low-top', 'no-lift', 'no-route',
  'unavailable', 'outside-domain', 'no-daylight'
] as const;
export type UnflyableCause = (typeof UNFLYABLE_CAUSES)[number];

export interface UnflyableDetail {
  readonly cause: UnflyableCause;
  readonly scope?: 'start' | 'corridor';
  readonly ceilingM?: number;
  readonly ceilingDatum?: 'MSL' | 'AGL';
  readonly flightLevel?: number;
  readonly windKmh?: number;
  readonly validTime?: string;
}

const unflyableDetailSchema = obj({
  cause: z.enum(UNFLYABLE_CAUSES),
  scope: opt(z.enum(['start', 'corridor'])),
  ceilingM: opt(rng(MIN_CEILING_M, MAX_CEILING_M)),
  ceilingDatum: opt(z.enum(['MSL', 'AGL'])),
  flightLevel: opt(rng(MIN_FLIGHT_LEVEL, MAX_FLIGHT_LEVEL)),
  windKmh: opt(rng(0, MAX_DIAGNOSTIC_WIND_KMH)),
  validTime: opt(idStr)
});

export interface RouteEstimateResponse {
  readonly version: 1;
  /** All returned tasks need a clearance check when the pilot includes controlled airspace. */
  readonly controlled?: 'include';
  readonly model: string;
  readonly buildId: string;
  readonly origin: {
    readonly lat: number;
    readonly lon: number;
    readonly name?: string;
    readonly groundM: number | null;
  };
  readonly localSolarDate: string;
  readonly polar?: XcPolarId;
  readonly trimSpeedKmh: number;
  readonly summary: {
    readonly maxOpenKm: number;
    readonly maxFaiTriangleKm: number;
    readonly maxFlatTriangleKm: number;
    readonly maxOutAndReturnKm: number;
    readonly recommendedMode: XcRouteMode | null;
    readonly bestStartFrame: string | null;
    readonly bestBearingDeg: number | null;
    readonly unflyableReason: UnflyableReason | null;
    readonly unflyableDetail?: UnflyableDetail;
    /** Valid time of the run's last frame where the forecast ends in daylight at the launch (#2370). */
    readonly forecastEndsAt?: string;
  };
  /** The best route of each type, best first. */
  readonly routes: readonly SuggestedXcRoute[];
  /** Routes that go elsewhere and rank close behind the best of their type, best first. */
  readonly alternatives?: readonly SuggestedXcRoute[];
}

const suggestedRouteSchema = obj({
  mode: modeEn,
  closed: bool,
  distanceKm: nonNeg,
  xcMultiplier: posNum,
  xcPoints: nonNeg,
  legShares: arr(nonNeg),
  legSpeedsKmh: opt(arr(posNum)),
  launchDwellSeconds: opt(nonNeg),
  startFrame: idStr,
  startTime: idStr,
  arrivalTime: idStr,
  durationMinutes: nonNeg,
  averageSpeedKmh: nonNeg,
  cruxClearanceM: num,
  meanClimbMps: nonNeg,
  robustLate30m: bool,
  domainClipped: bool,
  dangerAirspace: opt(bool),
  windAdvisory: opt(bool),
  turnpoints: arr(obj({
    ...latLon,
    name: opt(idStr),
    groundM: opt(nul(num))
  })).check(z.minLength(2))
});

export const routeEstimateResponseSchema: z.ZodMiniType<RouteEstimateResponse> = obj({
  version: z.literal(1),
  controlled: controlledAirspaceSchema,
  model: idStr,
  buildId: idStr,
  origin: obj({ ...latLon, name: opt(str), groundM: nul(num) }),
  localSolarDate: idStr,
  polar: opt(z.enum(XC_POLARS)),
  trimSpeedKmh: posNum,
  summary: obj({
    maxOpenKm: nonNeg,
    maxFaiTriangleKm: nonNeg,
    maxFlatTriangleKm: nonNeg,
    maxOutAndReturnKm: nonNeg,
    recommendedMode: nul(modeEn),
    bestStartFrame: nul(str),
    bestBearingDeg: nul(num),
    unflyableReason: nul(z.enum(UNFLYABLE_REASONS)),
    unflyableDetail: opt(unflyableDetailSchema),
    forecastEndsAt: opt(idStr)
  }),
  routes: arr(suggestedRouteSchema),
  alternatives: opt(arr(suggestedRouteSchema))
}).check(z.refine(
  r => (r.routes.length
    ? r.summary.unflyableReason === null && !r.summary.unflyableDetail
    : !r.summary.unflyableDetail || r.summary.unflyableReason !== null),
  'Invalid unflyable summary'
));

const iso = (ms: number): string => new Date(ms).toISOString();

export function resolveXcEstimateTime(...args: Parameters<typeof xcEstimateStart>): string {
  return xcEstimateStart(...args).time;
}

/** The estimator accepts a date or instant. A null start has no usable map coverage. */
export function xcEstimateStart(
  selectedMs: number,
  frames: readonly { readonly validMs: number }[],
  lat: number,
  lon: number,
  startMode: XcWindowMode,
  nowMs: number
): { time: string; atMs: number | null } {
  const instant = (atMs: number) => ({ time: iso(atMs), atMs });
  if (startMode === 'hour') return instant(selectedMs);
  const rl = Number(Number(lon.toFixed(5)).toFixed(4)), cLon = rl === 180 ? -180 : rl;
  const { index: dIdx, noonMs } = solarDayWindow(cLon, selectedMs);
  const sel = iso((dIdx + 0.5) * DAY_MS).slice(0, 10);
  if (!frames.length) return { time: sel, atMs: null };
  const day = frames.filter(f => solarDayIndex(cLon, f.validMs) === dIdx);
  if (!day.length) return { time: iso(selectedMs), atMs: null };
  const t0 = frames[0]!.validMs, t1 = frames.at(-1)!.validMs;
  const today = dIdx === solarDayIndex(cLon, nowMs);
  const bucket = Math.ceil(nowMs / 900_000) * 900_000;
  const daylight = day.some(f => (!today || f.validMs >= bucket) && solarPosition(lat, cLon, f.validMs).isDaylight);
  if (today && bucket > t0 && bucket <= t1 && daylight) return instant(bucket);
  const noon = Math.round(noonMs);
  if (noon >= t0 && noon <= t1) return { time: sel, atMs: daylight || selectedMs >= t0 ? noon : null };
  const first = day[0]!.validMs;
  return { time: iso(first), atMs: daylight ? first : null };
}
