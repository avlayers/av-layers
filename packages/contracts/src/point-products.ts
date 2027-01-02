/** Build-pinned batch samples and nearest-native-cell atmospheric profiles. */
import * as z from './zod.ts';
import type { SoaringViews } from '@av/soaring';
import { MAX_PROFILE_LEVELS, MAX_SAMPLE_VALUES } from './format.js';
import { frameSchema, modelIdSchema, sampleResponseV5Schema, timestampSchema } from './publication.js';

export const MAX_SAMPLE_POINTS = 64;
export const MAX_POINT_RESPONSE_BYTES = 1024 * 1024;
/**
 * The API may round point coordinates to 3 decimals for its cache key (roadmap #401), moving each coordinate at most
 * 0.0005° (about 56 m). It must round to nearest and never wrap longitude, or clients reject the echo.
 */
const SAMPLE_POINT_DECIMALS = 3;

/** True when an echoed point is the requested one or its rounding; the epsilon absorbs binary floating point at half steps. */
export function sampleEchoMatches(echo: { lat: number; lon: number }, asked: { lat: number; lon: number }): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.5 * 10 ** -SAMPLE_POINT_DECIMALS + 1e-12;
  return near(echo.lat, asked.lat) && near(echo.lon, asked.lon);
}

const PROFILE_RESPONSE_HEADER_BYTES = 2048;

/** Conservative admission for one frame: quantized levels, scalar cells and frame metadata. */
function profileFrameBytes(levelCount: number, layerCount: number): number {
  if (![levelCount, layerCount].every(value => Number.isSafeInteger(value) && value > 0)) throw new RangeError('Invalid profile response dimensions');
  return levelCount * 180 + layerCount * 400 + PROFILE_RESPONSE_HEADER_BYTES;
}

/** Conservative JSON admission for quantized profile levels, scalar cells and frame metadata. */
export function estimateProfileResponseBytes(frameCount: number, levelCount: number, layerCount: number): number {
  if (!Number.isSafeInteger(frameCount) || frameCount < 1) throw new RangeError('Invalid profile response dimensions');
  const bytes = PROFILE_RESPONSE_HEADER_BYTES + frameCount * profileFrameBytes(levelCount, layerCount);
  if (!Number.isSafeInteger(bytes)) throw new RangeError('Profile response size overflow');
  return bytes;
}

/** Largest frame count one profile response may carry, derived from the same admission estimate. */
export function maxProfileFrames(levelCount: number, layerCount: number): number {
  return Math.floor((MAX_POINT_RESPONSE_BYTES - PROFILE_RESPONSE_HEADER_BYTES) / profileFrameBytes(levelCount, layerCount));
}

export const multiPointSampleResponseSchema = /* @__PURE__ */ (() => z.strictObject({
  version: z.literal(1), model: modelIdSchema, buildId: z.string(), expiresAt: timestampSchema,
  points: z.array(z.strictObject({ index: z.number().check(z.int(), z.nonnegative(), z.lte(MAX_SAMPLE_POINTS - 1)), sample: sampleResponseV5Schema })).check(z.minLength(1), z.maxLength(MAX_SAMPLE_POINTS))
}).check(z.superRefine((result, ctx) => {
  for (let i = 0; i < result.points.length; i++) {
    const point = result.points[i]!;
    if (point.index !== i || point.sample.model !== result.model || point.sample.buildId !== result.buildId || point.sample.expiresAt !== result.expiresAt) ctx.addIssue({ code: 'custom', message: 'Batch sample identity mismatch' });
  }
})))();

// Readers of the limits alone can drop the response validator.
export const profileResponseSchema = /* @__PURE__ */ (() => {
  const scalar = z.nullable(z.number()), regime = z.nullable(z.boolean());
  const soaringViewsSchema = z.strictObject({
    usableLiftTopV2M: scalar, hcritWxtoflyM: scalar, dryHcritM: scalar, cuPotentialM: scalar, odPotentialM: scalar,
    wind10mSpeedMps: scalar, wind10mDirDeg: scalar,
    blMeanWindSpeedMps: scalar, blMeanWindDirDeg: scalar, blTopWindSpeedMps: scalar, blTopWindDirDeg: scalar,
    blWindShearMps: scalar, buoyancyShearRatio: scalar, cumulus: regime, overdeveloped: regime, cloudCapped: regime
  } satisfies { [Key in keyof SoaringViews]: z.ZodMiniType<SoaringViews[Key]> });

  const profileLevelSchema = z.strictObject({
    pressureHpa: z.nullable(z.number().check(z.positive())), heightM: scalar, temperatureC: scalar,
    dewPointC: scalar, uWindMps: scalar, vWindMps: scalar, omegaPaS: scalar
  });
  const nativeProfileSchema = z.strictObject({
    modelTerrainM: scalar, surfacePressureHpa: z.nullable(z.number().check(z.positive())), status: z.enum(['valid', 'unavailable', 'outside-domain']),
    levels: z.array(profileLevelSchema).check(z.maxLength(MAX_PROFILE_LEVELS))
  }).check(z.superRefine((profile, ctx) => {
    if (profile.status === 'valid' ? profile.modelTerrainM === null || !profile.levels.length
      : profile.status === 'unavailable' && profile.modelTerrainM !== null && profile.levels.length !== 0) ctx.addIssue({ code: 'custom', message: 'Profile status and values differ' });
    if (profile.status === 'outside-domain' && (profile.modelTerrainM !== null || profile.surfacePressureHpa !== null || profile.levels.length)) ctx.addIssue({ code: 'custom', message: 'Outside profile carries a surface state' });
    let previousHeight = -Infinity, previousPressure = Infinity;
    for (const level of profile.levels) {
      if ((level.heightM !== null && ((profile.modelTerrainM !== null && level.heightM < profile.modelTerrainM) || level.heightM <= previousHeight))
        || (level.pressureHpa !== null && level.pressureHpa >= previousPressure)) ctx.addIssue({ code: 'custom', message: 'Invalid profile coordinate order' });
      if (level.heightM !== null) previousHeight = level.heightM;
      if (level.pressureHpa !== null) previousPressure = level.pressureHpa;
    }
  }));
  return z.strictObject({
    version: z.literal(1), model: modelIdSchema, buildId: z.string(), cycle: timestampSchema, createdAt: timestampSchema, expiresAt: timestampSchema,
    lat: z.number().check(z.gte(-90), z.lte(90)), lon: z.number().check(z.gte(-180), z.lte(180)),
    cell: z.nullable(z.strictObject({ index: z.number().check(z.int(), z.nonnegative()), lat: z.number().check(z.gte(-90), z.lte(90)), lon: z.number().check(z.gte(-180), z.lte(180)), surfaceId: modelIdSchema })),
    method: sampleResponseV5Schema.shape.method, source: sampleResponseV5Schema.shape.source,
    frames: z.array(z.extend(frameSchema, {
      layers: sampleResponseV5Schema.shape.frames.def.element.shape.layers,
      profile: nativeProfileSchema,
      derived: z.extend(soaringViewsSchema, { mixedLayerLclM: scalar, effectiveCloudLimitM: scalar, belowGroundBridgeExceeded: z.optional(z.boolean()) })
    })).check(z.minLength(1), z.maxLength(MAX_SAMPLE_VALUES))
  });
})();

export type MultiPointSampleResponse = z.infer<typeof multiPointSampleResponseSchema>;
export type ProfileResponse = z.infer<typeof profileResponseSchema>;

/** One frame's full profiles with the launch samples already applied, ParaglidingEarth rows first. */
export const launchHoursResponseSchema = /* @__PURE__ */ (() => {
  const { model, buildId, lat, lon, frames } = profileResponseSchema.shape;
  const row = z.strictObject({ lat, lon, point: frames.def.element });
  return z.strictObject({
    model, buildId, sites: z.string(), frame: z.string(),
    pge: z.number().check(z.int(), z.nonnegative()),
    rows: z.array(row).check(z.minLength(1), z.maxLength(MAX_SAMPLE_POINTS))
  }).check(z.refine(({ pge, rows }) => pge <= rows.length));
})();
export type LaunchHoursResponse = z.infer<typeof launchHoursResponseSchema>;
