import * as z from './zod.ts';
import { BUILD_ID_PATTERN, MAX_RETAINED_BUILDS, MODEL_ID_PATTERN } from './format.js';

export const modelIdSchema = z.string().check(z.regex(MODEL_ID_PATTERN));
export type ModelId = z.infer<typeof modelIdSchema>;

export const timestamp = z.iso.datetime();
export const key = z.string().check(z.minLength(1));
export const sha256 = z.string().check(z.regex(/^[a-f0-9]{64}$/));
export const frameSchema = z.object({ id: key, validTime: timestamp, intervalStart: timestamp, intervalEnd: timestamp });
export const buildIdSchema = z.string().check(z.regex(BUILD_ID_PATTERN), z.refine(v => !v.includes('..'), { message: 'buildId must not contain ..' }));
export const safeSeq = z.number().check(z.int(), z.positive(), z.lte(Number.MAX_SAFE_INTEGER));
export const rollbackFields = {
  rolledBackFrom: z.optional(z.array(buildIdSchema).check(z.maxLength(MAX_RETAINED_BUILDS))),
  /** Committed model pointer epoch and sequence of this rollback. */
  activation: z.optional(z.tuple([safeSeq, safeSeq]))
};
export const retainedBuildSchema = z.object({ buildId: key, manifestKey: key, cycle: timestamp, expiresAt: timestamp });
export const pointerFields = <T extends typeof retainedBuildSchema>(retained: T) => ({
  version: z.literal(1), model: modelIdSchema, latestBuildId: key,
  retained: z.array(retained).check(z.minLength(1), z.maxLength(MAX_RETAINED_BUILDS))
});
export const hasLatestBuild = (p: { latestBuildId: string; retained: readonly { buildId: string }[] }) =>
  p.retained.some(b => b.buildId === p.latestBuildId);
export const mapDataReferenceSchema = z.strictObject({ sha256, bytes: z.number().check(z.int(), z.positive(), z.lte(1024 * 1024)) });
