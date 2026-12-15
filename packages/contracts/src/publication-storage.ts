import * as z from './zod.ts';
import { MAX_JSON_CONTAINER_ENTRIES, MAX_PROVENANCE_BYTES } from './json.js';
import { buildIdSchema, frameSchema, hasLatestBuild, key, mapDataReferenceSchema, modelIdSchema, pointerFields, retainedBuildSchema, sha256, timestamp, type ModelId } from './publication-fields.js';
import type { ManifestV5 } from './publication.js';

export const MAX_POINTER_ACTIVATIONS = 32;
const safeSeq = z.number().check(z.int(), z.positive(), z.lte(Number.MAX_SAFE_INTEGER));
/** One private publication probe, revoked by deleting its R2 object. */
export const PROBE_PREFIX = '/__av-probe';
export const PROBE_LIMIT = 2048;
export const PROBE_LIFETIME_MS = 60_000;
export const probeKey = (nonce: string) => `publication-probes/${nonce}.json`;
const storedBuild = z.extend(retainedBuildSchema, { mapData: z.optional(mapDataReferenceSchema) });
export const probeSchema = z.strictObject({
  environment: z.enum(['production', 'staging']), expires: safeSeq,
  model: modelIdSchema, entry: storedBuild,
  digest: sha256, secret: sha256
});
export type PublicationProbe = z.infer<typeof probeSchema>;
export function probeMessage(probe: PublicationProbe, url: URL): Uint8Array {
  return new TextEncoder().encode([probe.environment, probe.model, probe.entry.buildId, probe.digest, probe.expires, url.href].join('\n'));
}

export const pointerActivationSchema = z.object({
  seq: safeSeq,
  kind: z.enum(['publish', 'rollback']),
  buildId: buildIdSchema,
  cycle: timestamp,
  intentAt: timestamp,
  previousBuildId: z.optional(buildIdSchema)
});
export type PointerActivation = z.infer<typeof pointerActivationSchema>;
export const storedModelPointerSchema = z.object({
  ...pointerFields(storedBuild),
  epoch: z.optional(safeSeq),
  nextSeq: z.optional(safeSeq),
  activations: z.optional(z.array(pointerActivationSchema).check(z.maxLength(MAX_POINTER_ACTIVATIONS)))
}).check(
  z.refine(hasLatestBuild, { message: 'latest build must be retained' }),
  z.refine(p => {
    if (!p.activations?.length) return true;
    for (let i = 1; i < p.activations.length; i++) if (p.activations[i]!.seq >= p.activations[i - 1]!.seq) return false;
    return p.nextSeq === undefined || p.nextSeq > p.activations[0]!.seq;
  }, { message: 'pointer activations must be strictly descending and below nextSeq' })
);
export type StoredModelPointer = z.infer<typeof storedModelPointerSchema>;
export const activationConfirmationSchema = z.strictObject({
  version: z.literal(1),
  environment: z.enum(['staging', 'production']),
  model: modelIdSchema,
  epoch: safeSeq,
  seq: safeSeq,
  buildId: buildIdSchema,
  cycle: timestamp,
  kind: z.enum(['publish', 'rollback']),
  intentAt: timestamp,
  confirmedAt: timestamp,
  preSeq: safeSeq,
  postSeq: safeSeq,
  status: z.enum(['verified', 'slow', 'superseded', 'failed']),
  smokeVerifyWallMs: z.optional(z.number().check(z.int(), z.nonnegative(), z.lte(Number.MAX_SAFE_INTEGER))),
  apiBaseUrl: z.optional(key),
  error: z.optional(z.string().check(z.maxLength(2048)))
});
export type ActivationConfirmation = z.infer<typeof activationConfirmationSchema>;
export function activationConfirmationKey(environment: 'staging' | 'production', model: ModelId, epoch: number, seq: number, buildId: string): string {
  if (environment !== 'staging' && environment !== 'production') throw new RangeError('Invalid activation environment');
  modelIdSchema.parse(model);
  safeSeq.parse(epoch);
  safeSeq.parse(seq);
  buildIdSchema.parse(buildId);
  return `ledger/v1/${environment}/${model}/confirmed/${epoch}-${seq}-${buildId}.json`;
}

export const healthSchema = z.object({
  ok: z.boolean(), deploymentId: z.optional(z.string()), capabilities: z.optional(z.array(z.string())),
  readers: z.optional(z.record(z.string(), z.string()))
});
export type Health = z.infer<typeof healthSchema>;

const provenanceIdentity = { model: modelIdSchema, buildId: key, cycle: timestamp };
const provenanceDescription = { ...provenanceIdentity, provider: z.optional(z.string().check(z.minLength(1), z.maxLength(256))), temporalApproximation: z.optional(z.string().check(z.maxLength(2048))) };
export const provenanceFrameReferenceSchema = z.strictObject({ hour: z.number().check(z.int(), z.positive()), frame: key, key,
  bytes: z.number().check(z.int(), z.positive(), z.lte(MAX_PROVENANCE_BYTES)), sha256 });
export type ProvenanceFrameReference = z.infer<typeof provenanceFrameReferenceSchema>;
export const frameProvenanceSchema = z.strictObject({ version: z.literal(1), ...provenanceIdentity,
  frame: frameSchema, hour: z.number().check(z.int(), z.positive()), intervals: z.unknown(), receipt: z.unknown() });
export const provenanceSchema = z.strictObject({
  version: z.literal(2), ...provenanceDescription,
  frames: z.array(provenanceFrameReferenceSchema).check(z.minLength(1), z.maxLength(MAX_JSON_CONTAINER_ENTRIES))
});

export function parseProvenance(
  raw: unknown,
  manifest: Pick<ManifestV5, 'model' | 'buildId' | 'cycle'> & Partial<Pick<ManifestV5, 'frames'>>
): z.infer<typeof provenanceSchema> {
  const provenance = provenanceSchema.parse(raw);
  if (provenance.model !== manifest.model || provenance.buildId !== manifest.buildId || provenance.cycle !== manifest.cycle) {
    throw new Error('Provenance does not match manifest');
  }
  if (manifest.frames && provenance.frames.length !== manifest.frames.length) throw new Error('Incomplete provenance frames');
  for (const [index, reference] of provenance.frames.entries()) {
    const frame = manifest.frames?.[index];
    if (reference.frame !== `f${String(reference.hour).padStart(3, '0')}`
        || reference.key !== `builds/${manifest.model}/${manifest.buildId}/provenance/${reference.frame}.json`
        || (index > 0 && reference.hour <= provenance.frames[index - 1]!.hour)
        || (frame && (reference.frame !== frame.id || Date.parse(frame.validTime) !== Date.parse(manifest.cycle) + reference.hour * 3_600_000))) {
      throw new Error('Invalid provenance frame reference');
    }
  }
  return provenance;
}

export function parseFrameProvenance(raw: unknown, identity: Pick<ManifestV5, 'model' | 'buildId' | 'cycle'> & Partial<Pick<ManifestV5, 'layers'>>, frame: ManifestV5['frames'][number]) {
  const value = frameProvenanceSchema.parse(raw);
  const requiresPrecipitation = identity.layers?.includes('precip-rate') || (value.intervals as { precipitationWindow?: unknown } | null)?.precipitationWindow !== undefined;
  if (value.model !== identity.model || value.buildId !== identity.buildId || value.cycle !== identity.cycle
      || value.frame.id !== frame.id || value.frame.validTime !== frame.validTime || value.frame.intervalStart !== frame.intervalStart || value.frame.intervalEnd !== frame.intervalEnd
      || Date.parse(frame.validTime) !== Date.parse(identity.cycle) + value.hour * 3_600_000
      || !matchesFrameIntervals(value.intervals, frame, requiresPrecipitation)) {
    throw new Error('Provenance frame does not match manifest');
  }
  return value;
}

export function matchesFrameIntervals(intervals: unknown, frame: ManifestV5['frames'][number], requiresPrecipitation: boolean): boolean {
  if (!intervals || typeof intervals !== 'object') return false;
  const value = intervals as { profileTime?: unknown; fluxWindow?: { start?: unknown; end?: unknown }; precipitationWindow?: { start?: unknown; end?: unknown } };
  const sameInstant = (value: unknown, expected: string): boolean => typeof value === 'string' && Date.parse(value) === Date.parse(expected);
  return sameInstant(value.profileTime, frame.validTime)
    && sameInstant(value.fluxWindow?.start, frame.intervalStart) && sameInstant(value.fluxWindow?.end, frame.intervalEnd)
    && (!requiresPrecipitation || (sameInstant(value.precipitationWindow?.start, frame.intervalStart) && sameInstant(value.precipitationWindow?.end, frame.intervalEnd)));
}
