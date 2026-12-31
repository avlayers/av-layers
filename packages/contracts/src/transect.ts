/** Bounded single-frame vertical transect over native atmospheric profile columns. */
import * as z from './zod.ts';
import { MAX_PROFILE_LEVELS, MAX_SAMPLE_RANGE_BYTES } from './format.js';
import { MAX_POINT_RESPONSE_BYTES } from './point-products.js';
import { frameSchema, modelIdSchema, timestampSchema } from './publication.js';

export const MAX_TRANSECT_COLUMNS = 64;
export const DEFAULT_TRANSECT_COLUMNS = 48;
/** Six waves of 8 concurrent R2 reads: fits every 48-column fine-model route within the range-byte budget. */
export const MAX_TRANSECT_R2_READS = 48;
export const MAX_TRANSECT_RANGE_BYTES = MAX_SAMPLE_RANGE_BYTES;
export const MAX_TRANSECT_RESPONSE_BYTES = MAX_POINT_RESPONSE_BYTES;
/** Grids finer than or equal to this spacing resolve trapped lee waves and rotor bands. */
const WAVE_CAPABLE_MAX_GRID_KM = 3.5;

export function isWaveCapableGridKm(gridKm: number): boolean {
  return Number.isFinite(gridKm) && gridKm > 0 && gridKm <= WAVE_CAPABLE_MAX_GRID_KM;
}

// Readers of the limits alone can drop the response validator.
export const transectResponseSchema = /* @__PURE__ */ (() => {
  const nullableNumber = z.nullable(z.number());
  const levelSeries = z.array(nullableNumber).check(z.maxLength(MAX_PROFILE_LEVELS));

  const transectColumnSchema = z.strictObject({
    distanceM: z.number().check(z.nonnegative()),
    lat: z.number().check(z.gte(-90), z.lte(90)),
    lon: z.number().check(z.gte(-180), z.lte(180)),
    bearingDeg: z.number().check(z.gte(0), z.lt(360)),
    status: z.enum(['valid', 'unavailable', 'outside-domain']),
    terrainM: nullableNumber,
    z: levelSeries,
    theta: levelSeries,
    w: levelSeries,
    rh: levelSeries,
    uAlong: levelSeries,
    vCross: levelSeries
  }).check(z.superRefine((column, ctx) => {
    const n = column.z.length;
    if (column.theta.length !== n || column.w.length !== n || column.rh.length !== n || column.uAlong.length !== n || column.vCross.length !== n) {
      ctx.addIssue({ code: 'custom', message: 'Transect column level arrays must have equal length' });
    }
    if (column.status === 'outside-domain' && (column.terrainM !== null || n !== 0)) {
      ctx.addIssue({ code: 'custom', message: 'Outside transect column carries a surface state' });
    }
  }));

  return z.strictObject({
    version: z.literal(1),
    model: modelIdSchema,
    buildId: z.string(),
    cycle: timestampSchema,
    createdAt: timestampSchema,
    expiresAt: timestampSchema,
    frame: frameSchema,
    gridKm: z.number().check(z.positive()),
    waveCapable: z.boolean(),
    lengthM: z.number().check(z.nonnegative()),
    columns: z.array(transectColumnSchema).check(z.minLength(2), z.maxLength(MAX_TRANSECT_COLUMNS))
  }).check(z.superRefine((result, ctx) => {
    if (result.waveCapable !== isWaveCapableGridKm(result.gridKm)) {
      ctx.addIssue({ code: 'custom', message: 'waveCapable must match gridKm <= 3.5' });
    }
    let previousDistance = -1;
    for (const column of result.columns) {
      if (column.distanceM < previousDistance) {
        ctx.addIssue({ code: 'custom', message: 'Transect column distances must be non-decreasing' });
        break;
      }
      previousDistance = column.distanceM;
    }
  }));
})();

export type TransectColumn = TransectResponse['columns'][number];
export type TransectResponse = z.infer<typeof transectResponseSchema>;
