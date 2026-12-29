import { XC_POLARS, XC_ROUTE_MODES, type XcPolarId, type XcRouteMode, type XcShapeMode, type XcWindowMode } from './layers.ts';
import * as z from './zod.ts';

export { type XcRouteMode, type XcShapeMode, type XcWindowMode };

export function cleanOriginName(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = [...raw.trim().replace(/[\u0000-\u001f\u007f]/g, '')].slice(0, 64).join('');
  return cleaned || undefined;
}

export const XC_QUERY_MODES = ['auto', ...XC_ROUTE_MODES] as const;
export type XcQueryMode = (typeof XC_QUERY_MODES)[number];

/**
 * Published World XContest scoring multipliers (§§2.5, 4.1, 4.2) for closed circuits (closing gap < 5%) and free flight:
 * - Closed FAI triangle (each leg >= 28% of total distance, gap < 5%): 1.6 pt/km
 * - Closed free / flat triangle (gap < 5%): 1.4 pt/km
 * - Free flight / open distance & out-and-return (up to 3 turnpoints): 1.0 pt/km
 */
export const XC_MULTIPLIERS: Readonly<Record<XcRouteMode, number>> = {
  fai: 1.6,
  flat: 1.4,
  oar: 1.0,
  open: 1.0
};

/** Published 28% FAI minimum leg share for scoring, and 28.5% planning floor leaving cylinder-tangent margin. */
export const FAI_SCORE_MIN_LEG_SHARE = 0.28;
export const FAI_MIN_LEG_SHARE = 0.285;
export const FLAT_MIN_LEG_SHARE = 0.15;

/** Maximum suggested task length (m), staying strictly within Route Planner's 500 km `MAX_ROUTE_M` and polyline guard. */
export const MAX_SUGGESTED_ROUTE_M = 495_000;

/** Response size cap (1 MiB, matching docs/serving-budgets.md JSON product cap). */
export const MAX_XC_RESPONSE_BYTES = 1024 * 1024;

const finiteLon = z.number().check(z.gte(-180), z.lte(180));
const finiteLat = z.number().check(z.gte(-90), z.lte(90));
const nonNeg = z.number().check(z.gte(0));
const posNum = z.number().check(z.gt(0));
const idStr = z.string().check(z.minLength(1), z.maxLength(128));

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

export interface RouteEstimateResponse {
  readonly version: 1;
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
  };
  readonly routes: readonly SuggestedXcRoute[];
}

export const routeEstimateResponseSchema: z.ZodMiniType<RouteEstimateResponse> = z.object({
  version: z.literal(1),
  model: idStr,
  buildId: idStr,
  origin: z.object({
    lat: finiteLat,
    lon: finiteLon,
    name: z.optional(z.string()),
    groundM: z.nullable(z.number())
  }),
  localSolarDate: idStr,
  polar: z.optional(z.enum(XC_POLARS)),
  trimSpeedKmh: posNum,
  summary: z.object({
    maxOpenKm: nonNeg,
    maxFaiTriangleKm: nonNeg,
    maxFlatTriangleKm: nonNeg,
    maxOutAndReturnKm: nonNeg,
    recommendedMode: z.nullable(z.enum(XC_ROUTE_MODES)),
    bestStartFrame: z.nullable(z.string()),
    bestBearingDeg: z.nullable(z.number()),
    unflyableReason: z.nullable(z.enum(UNFLYABLE_REASONS))
  }),
  routes: z.array(z.object({
    mode: z.enum(XC_ROUTE_MODES),
    closed: z.boolean(),
    distanceKm: nonNeg,
    xcMultiplier: posNum,
    xcPoints: nonNeg,
    legShares: z.array(nonNeg),
    legSpeedsKmh: z.optional(z.array(posNum)),
    launchDwellSeconds: z.optional(nonNeg),
    startFrame: idStr,
    startTime: idStr,
    arrivalTime: idStr,
    durationMinutes: nonNeg,
    averageSpeedKmh: nonNeg,
    cruxClearanceM: z.number(),
    meanClimbMps: nonNeg,
    robustLate30m: z.boolean(),
    domainClipped: z.boolean(),
    dangerAirspace: z.optional(z.boolean()),
    windAdvisory: z.optional(z.boolean()),
    turnpoints: z.array(z.object({
      lat: finiteLat,
      lon: finiteLon,
      name: z.optional(idStr),
      groundM: z.optional(z.nullable(z.number()))
    })).check(z.minLength(2))
  }))
});
