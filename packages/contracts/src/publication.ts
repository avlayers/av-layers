import { DAY_MS, HOUR_MS } from './time.js';
import * as z from './zod.ts';
import { LAYER_IDS, layerSurface, renderedLayers, type LayerId } from './layers.js';
import { layerDescriptorSchema, layerIdSchema, paletteSchema, sampleStatusSchema } from './layer-schemas.js';
import { methodDescriptorSchema, methodIdSchema } from './method-schemas.js';
import { gridSchema, sameGrid } from './grid-schema.js';
import { CELL_BYTES, PAGED_SPARSE_ROOT_LIMIT, SAMPLE_BLOCK_SIZE, MAX_SAMPLE_VALUES, MAX_NATIVE_ZOOM, PROFILE_PACK_FORMAT, PROFILE_HEADER_BYTES, PROFILE_LEVEL_BYTES, MAX_PROFILE_LEVELS } from './format.js';
import { MAX_JSON_CONTAINER_ENTRIES } from './json.js';
import { frameSchema, hasLatestBuild, key, mapDataReferenceSchema, modelIdSchema, pointerFields, retainedBuildSchema, rollbackFields, sha256, timestamp } from './publication-fields.js';

export { buildIdSchema, frameSchema, modelIdSchema, timestamp as timestampSchema, type ModelId } from './publication-fields.js';
export * from './publication-storage.js';

export const descriptorSchema = z.object({
  layers: z.record(z.string(), layerDescriptorSchema), palettes: z.array(paletteSchema).check(z.minLength(1), z.maxLength(16)),
  methods: z.record(methodIdSchema, methodDescriptorSchema),
  attribution: z.string().check(z.minLength(1), z.maxLength(2048)), coverageDescription: z.string().check(z.maxLength(2048)),
  bounds: z.tuple([z.number(), z.number().check(z.gte(-90), z.lte(90)), z.number(), z.number().check(z.gte(-90), z.lte(90))]),
  maxSampleValues: z.number().check(z.int(), z.positive(), z.lte(MAX_SAMPLE_VALUES))
}).check(z.superRefine((descriptors, ctx) => {
  for (const layer of Object.values(descriptors.layers)) {
    const method = descriptors.methods[layer.methodId];
    if (!method || !method.outputs.includes(layer.id)) ctx.addIssue({ code: 'custom', path: ['methods', layer.methodId], message: 'Layer lacks its declared method output' });
  }
  for (const [id, method] of Object.entries(descriptors.methods)) {
    if (method.id !== id || !Object.values(descriptors.layers).some(layer => layer.methodId === id)) ctx.addIssue({ code: 'custom', path: ['methods', id], message: 'Method identity or layer membership mismatch' });
  }
}));
export const recipeIdentitySchema = z.object({
  id: z.string().check(z.minLength(1), z.maxLength(128)), hash: z.string().check(z.regex(/^[a-f0-9]{64}$/)),
  source: z.object({ modelFamily: modelIdSchema, configurationId: z.string().check(z.minLength(1)), domainId: z.string().check(z.minLength(1)) }),
  sourceRevision: z.string().check(z.minLength(1), z.maxLength(128)), sourceDirty: z.boolean(), lockHash: z.string().check(z.regex(/^[a-f0-9]{64}$/))
});
/** Retained raster archives can stop at `maxZoom` below the surface's coverage zoom. */
export const artifactSchema = z.object({ layer: layerIdSchema, frame: key, tilesKey: key, tilesSha256: sha256,
  maxZoom: z.optional(z.number().check(z.int(), z.gte(0), z.lte(MAX_NATIVE_ZOOM))) });
const methodIdentitySchema = z.object({ id: key, hash: sha256 });
const coverageReferenceSchema = z.object({ id: key, hash: sha256, maskKey: key, maxZoom: z.number().check(z.int(), z.gte(0), z.lte(MAX_NATIVE_ZOOM)) });
const publicationShape = {
  descriptors: descriptorSchema, recipe: recipeIdentitySchema, model: modelIdSchema,
  buildId: key, cycle: timestamp, createdAt: timestamp, expiresAt: timestamp, method: methodIdentitySchema,
  frames: z.array(frameSchema).check(z.minLength(1), z.maxLength(MAX_JSON_CONTAINER_ENTRIES)), layers: z.array(layerIdSchema).check(z.minLength(1), z.maxLength(LAYER_IDS.length)),
  // Current builds write an empty array. Legacy builds require one archive per map frame and rendered layer.
  artifacts: z.array(artifactSchema).check(z.maxLength(MAX_JSON_CONTAINER_ENTRIES)),
  source: z.catchall(z.object({ provider: key, provenanceKey: key, provenanceSha256: sha256 }), z.unknown()),
  tool: z.looseObject({
    useStoredMslNoLift: z.literal(true),
    profileDewpointReference: z.optional(z.literal('liquid-vapor-pressure')),
    pagedCoverage: z.optional(z.record(sha256, z.strictObject({ sha256, bytes: z.number().check(z.int(), z.positive(), z.lte(PAGED_SPARSE_ROOT_LIMIT)) })))
  }), palettes: z.array(key).check(z.minLength(1)), metrics: z.record(z.string(), z.unknown())
};

export const modelPointerSchema = z.object({ ...pointerFields(retainedBuildSchema), ...rollbackFields }).check(z.refine(hasLatestBuild, { message: 'latest build must be retained' }));
// Per-second ages are optional so the API can drop them and answer a warm `latest` or catalog with 304 (roadmap #401).
const freshnessSchema = z.object({
  ageSeconds: z.optional(z.number()),
  expiresAt: z.string(),
  cycle: z.optional(z.string()),
  cycleAgeSeconds: z.optional(z.number()),
  earliestValidTime: z.optional(z.string()),
  latestValidTime: z.optional(z.string()),
  horizonRemainingSeconds: z.optional(z.number()),
  horizonExhausted: z.optional(z.boolean())
});
export type ModelPointer = z.infer<typeof modelPointerSchema>;
type FreshnessSummary = z.infer<typeof freshnessSchema>;

const safePositive = z.number().check(z.int(), z.positive(), z.lte(Number.MAX_SAFE_INTEGER));
const safeNonnegative = z.number().check(z.int(), z.nonnegative(), z.lte(Number.MAX_SAFE_INTEGER));
const shardSchema = z.strictObject({
  firstBlock: safeNonnegative, blockCount: safePositive, storedCells: safePositive,
  bytes: safePositive.check(z.lte(64 * 1024 * 1024)), key, sha256
});
const frameGroupShardSchema = z.extend(shardSchema, {
  group: safeNonnegative, firstFrame: safeNonnegative, frameCount: safePositive, blockShard: safeNonnegative
});
const sampleV5Base = {
  blockSize: z.literal(SAMPLE_BLOCK_SIZE), channelOrder: z.literal('frame-then-layer'), channelCount: safePositive,
  coverageHash: sha256, blockCount: safePositive, storedCells: safePositive
};
const hasValidProfileRecord = (pack: { levelCount: number; recordBytes: number }) => pack.recordBytes === PROFILE_HEADER_BYTES + pack.levelCount * PROFILE_LEVEL_BYTES;
const profilePackSchema = z.strictObject({
  format: z.literal(PROFILE_PACK_FORMAT), blockSize: z.literal(SAMPLE_BLOCK_SIZE),
  levelCount: safePositive.check(z.lte(MAX_PROFILE_LEVELS)), recordBytes: safePositive,
  coverageHash: sha256, blockCount: safePositive, storedCells: safePositive,
  groups: z.array(z.strictObject({ firstFrame: safeNonnegative, frameCount: safePositive, shards: z.array(shardSchema).check(z.minLength(1), z.maxLength(MAX_JSON_CONTAINER_ENTRIES)) })).check(z.minLength(1), z.maxLength(MAX_JSON_CONTAINER_ENTRIES))
}).check(z.refine(hasValidProfileRecord, 'Profile record width differs from level capacity'));
const surfaceV5Schema = z.strictObject({
  id: modelIdSchema, kind: z.enum(['native', 'fine']), grid: gridSchema, gridHash: sha256,
  coverage: z.strictObject({ ...coverageReferenceSchema.shape, gridHash: sha256 }),
  layers: z.array(layerIdSchema).check(z.minLength(1), z.maxLength(LAYER_IDS.length)),
  samples: z.strictObject({ ...sampleV5Base, format: z.literal('frame-group-block-shards-v1'), shards: z.array(frameGroupShardSchema).check(z.minLength(1), z.maxLength(MAX_JSON_CONTAINER_ENTRIES)) }),
  profiles: z.optional(profilePackSchema),
  terrain: z.optional(z.strictObject({
    dataId: sha256, key: z.string().check(z.regex(/^terrain\/prepared\/[a-f0-9]{64}\/manifest\.json$/)),
    sha256, verticalDatum: z.string().check(z.minLength(1), z.maxLength(80)), surface: z.string().check(z.minLength(1), z.maxLength(80)),
    gridHash: sha256, coverageHash: sha256, layoutVersion: z.literal(1)
  }))
});
export type ForecastSurfaceV5 = z.infer<typeof surfaceV5Schema>;
/** Older publishers still check this capability on /healthz. */
export const ARTIFACT_MAX_ZOOM_CAPABILITY = 'artifact-max-zoom';
/**
 * The `/healthz` capability of an API that reads the stored formats this code writes. A forecast builds at the commit the API
 * serves and publishes when the deployed API lists it and reads the product the same way (`readerDigest`), whatever has
 * deployed since the build started. Rename it (`manifest-format-4`) when a stored-format change would make an older API
 * misread a build; publication-format.test.ts says when.
 * Deployed APIs keep advertising prior names so a rolling publish can finish against either revision.
 */
export const MANIFEST_FORMAT_CAPABILITY = 'manifest-format-4';
/** Prior `/healthz` capability names a deployed API still lists while older publishers and clients catch up. */
export const MANIFEST_FORMAT_CAPABILITIES = ['manifest-format-1', 'manifest-format-2', 'manifest-format-3', MANIFEST_FORMAT_CAPABILITY] as const;
const { source, tool, palettes, metrics, ...publicationIdentity } = publicationShape;
const manifestV5BaseSchema = z.strictObject({
  version: z.literal(5), ...publicationIdentity, surfaces: z.array(surfaceV5Schema).check(z.minLength(1), z.maxLength(2)),
  source, tool, palettes, metrics, mapFrameCount: z.optional(safePositive), mapData: z.optional(mapDataReferenceSchema)
});
export const manifestV5Schema = manifestV5BaseSchema.check(z.superRefine((manifest, ctx) => {
  try { validateV5Records(manifest); }
  catch (error) { ctx.addIssue({ code: 'custom', message: error instanceof Error ? error.message : 'Invalid v5 manifest' }); }
}));
export type ManifestV5 = z.infer<typeof manifestV5Schema>;
/** @internal */
export const manifestV5ClientSchemaParts = /* @__PURE__ */ (() => ({
  manifest: manifestV5BaseSchema, surface: surfaceV5Schema, profiles: profilePackSchema,
  safePositive, safeNonnegative, hasValidProfileRecord, validate: validateV5Records
}))();
/** Whether `forcing` can be the parent run behind `cycle`: on the hour, at or before it, less than a day earlier. */
export function isForcingCycle(forcing: unknown, cycle: string): forcing is string {
  const at = typeof forcing === 'string' ? Date.parse(forcing) : NaN, age = Date.parse(cycle) - at;
  return at % HOUR_MS === 0 && age >= 0 && age < DAY_MS;
}
export const clientLatestSchema = z.object({ pointer: modelPointerSchema, manifest: z.optional(z.unknown()), templates: z.optional(z.record(z.string(), z.string())), freshness: freshnessSchema });
/** @internal */
export const latestV5Schema = /* @__PURE__ */ (() => z.extend(clientLatestSchema, { manifest: z.optional(manifestV5Schema) }))();

const sampleValueV5Schema = z.strictObject({ value: z.nullable(z.number()), status: sampleStatusSchema,
  support: z.number().check(z.int()), interpolated: z.boolean(), surfaceId: modelIdSchema });
export const sampleResponseV5Schema = z.strictObject({
  version: z.literal(5), model: z.string(), buildId: z.string(),
  lat: z.number(), lon: z.number(), method: methodIdentitySchema,
  source: publicationShape.source, expiresAt: z.string(),
  surfaces: z.array(z.pick(surfaceV5Schema, { id: true, kind: true, layers: true, coverage: true })).check(z.minLength(1), z.maxLength(2)),
  frames: z.array(z.extend(frameSchema, { layers: z.record(z.string(), sampleValueV5Schema) }))
}).check(z.superRefine((response, ctx) => {
  const owners = new Map<string, string>(), ids = new Set<string>(), kinds = new Set<string>();
  for (const surface of response.surfaces) {
    if (ids.has(surface.id) || kinds.has(surface.kind)) ctx.addIssue({ code: 'custom', message: 'Duplicate surface identity' });
    ids.add(surface.id); kinds.add(surface.kind);
    for (const layer of surface.layers) {
      if (owners.has(layer) || surface.kind !== layerSurface(layer)) ctx.addIssue({ code: 'custom', message: 'Invalid layer ownership' });
      owners.set(layer, surface.id);
    }
  }
  for (const frame of response.frames) for (const [layer, value] of Object.entries(frame.layers)) {
    if (owners.get(layer) !== value.surfaceId) ctx.addIssue({ code: 'custom', message: 'Sample surface does not own layer' });
  }
}));
const catalogBoundsSchema = z.tuple([z.number().check(z.gte(-180), z.lte(180)), z.number().check(z.gte(-90), z.lte(90)),
  z.number().check(z.gte(-180), z.lte(180)), z.number().check(z.gte(-90), z.lte(90))]).check(z.refine(([, south, , north]) => south <= north));

export const CATALOG_MODEL_ERRORS = [
  'publication-unavailable',
  'storage-unavailable',
  'publication-invalid',
  'publication-incomplete',
  'not-retained'
] as const;
export type CatalogModelError = (typeof CATALOG_MODEL_ERRORS)[number];

const catalogModelBase = {
  model: modelIdSchema,
  label: z.optional(z.string()),
  nominalDxMeters: z.optional(z.number().check(z.int(), z.positive())),
  bounds: z.optional(catalogBoundsSchema),
  available: z.boolean(),
  latest: z.optional(z.string()),
  /** The build `latest` serves, so a client can tell a same-cycle correction from the build it holds. */
  latestBuildId: z.optional(z.string()),
  /** Build IDs displaced by contiguous trailing rollbacks to `latestBuildId`, omitted after a newer publish. */
  ...rollbackFields,
  cycle: z.optional(z.string()),
  expiresAt: z.optional(z.string()),
  surfaces: z.optional(sampleResponseV5Schema.shape.surfaces),
  ageSeconds: z.optional(z.number()),
  freshness: z.optional(freshnessSchema),
  /** Point-only frames past the map's (the GFS outlook); absent while the map holds every frame. */
  outlookFrames: z.optional(z.number().check(z.int(), z.positive()))
};
export const catalogSchema = /* @__PURE__ */ (() => {
  const catalogModelSchema = z.object({ ...catalogModelBase, error: z.optional(z.enum(CATALOG_MODEL_ERRORS)) });
  return z.object({ models: z.array(catalogModelSchema).check(z.maxLength(256)), deploymentId: z.optional(z.string().check(z.maxLength(128))) });
})();
/** Forward-compatible catalog schema for clients: accepts future per-model error codes without rejecting `/v1/catalog`. */
export const clientCatalogSchema = z.object({
  models: z.array(z.object({ ...catalogModelBase, error: z.optional(z.string()) })).check(z.maxLength(256)),
  deploymentId: z.optional(z.string().check(z.maxLength(128)))
});
export type CatalogModelEntry = z.infer<typeof clientCatalogSchema>['models'][number];

export function validateArtifactRecordsV5(manifest: ManifestV5): void {
  validateV5Records(manifestV5BaseSchema.parse(manifest));
}

type ValidatedFrameGroup = { readonly firstFrame: number; readonly frameCount: number };
type ValidatedSamples = ForecastSurfaceV5['samples'] | (Omit<ForecastSurfaceV5['samples'], 'shards'> & { readonly groups: readonly ValidatedFrameGroup[] });
type ValidatedProfiles = NonNullable<ForecastSurfaceV5['profiles']> | (Omit<NonNullable<ForecastSurfaceV5['profiles']>, 'groups'> & { readonly groups: readonly ValidatedFrameGroup[] });
type ValidatedSurface = Omit<ForecastSurfaceV5, 'samples' | 'profiles'> & { readonly samples: ValidatedSamples; readonly profiles?: ValidatedProfiles };
type ValidatedManifest = Omit<ManifestV5, 'surfaces'> & { readonly surfaces: readonly ValidatedSurface[] };

function validateV5Records(manifest: ValidatedManifest): void {
  if (manifest.mapFrameCount !== undefined && manifest.mapFrameCount > manifest.frames.length) throw new Error('Invalid map frame prefix');
  if (!/^\d{8}T\d{6}Z-[a-f0-9-]{36}$/.test(manifest.buildId)) throw new Error('Invalid build ID');
  const frames = new Set(manifest.frames.map(frame => frame.id)), mapFrames = new Set(renderedFrames(manifest).map(frame => frame.id)), layers = new Set(manifest.layers);
  if (frames.size !== manifest.frames.length || layers.size !== manifest.layers.length) throw new Error('Duplicate frames or layers');
  const methods = new Set<string>();
  for (const layer of manifest.layers) {
    const descriptor = manifest.descriptors.layers[layer];
    if (!descriptor || descriptor.id !== layer || (descriptor.delivery !== 'samples-only' && !manifest.descriptors.palettes.some(p => p.id === descriptor.palette))) throw new Error('Incomplete product descriptors');
    methods.add(descriptor.methodId);
  }
  if (manifest.method.id !== [...methods].join('+')) throw new Error('Method identity does not match published descriptor snapshots');
  for (const frame of manifest.frames) {
    if (Date.parse(frame.intervalStart) > Date.parse(frame.intervalEnd) || Date.parse(frame.validTime) !== Date.parse(frame.intervalEnd)) throw new Error('Invalid frame time support');
  }
  const prefix = `builds/${manifest.model}/${manifest.buildId}`;
  const owned = new Set<LayerId>(), ids = new Set<string>(), kinds = new Set<string>(), keys = new Set<string>();
  for (const surface of manifest.surfaces) {
    if (ids.has(surface.id) || kinds.has(surface.kind)) throw new Error('Duplicate surface identity');
    ids.add(surface.id); kinds.add(surface.kind);
    if (surface.coverage.gridHash !== surface.gridHash || surface.samples.coverageHash !== surface.coverage.hash
      || !new RegExp(`^coverage/${surface.coverage.hash}/[a-z0-9][a-z0-9._-]*$`).test(surface.coverage.maskKey)) throw new Error('Coverage identity mismatch');
    if ((surface.kind === 'fine') !== (surface.terrain !== undefined)) throw new Error('Fine surface requires terrain identity');
    if (surface.terrain && (surface.terrain.gridHash !== surface.gridHash || surface.terrain.coverageHash !== surface.coverage.hash)) throw new Error('Terrain identity mismatch');
    let previous = -1;
    for (const layer of surface.layers) {
      const index = manifest.layers.indexOf(layer);
      if (index <= previous || owned.has(layer) || surface.kind !== layerSurface(layer)) throw new Error('Invalid layer ownership or order');
      previous = index; owned.add(layer);
    }
    const expectedFrames = surfaceFrameCount(manifest, surface);
    const samples = surface.samples, expectedChannels = expectedFrames * surface.layers.length;
    if (samples.channelCount !== expectedChannels) throw new Error('Invalid channel count');
    const blockSlots = Math.ceil(surface.grid.width / SAMPLE_BLOCK_SIZE) * Math.ceil(surface.grid.height / SAMPLE_BLOCK_SIZE);
    if (!Number.isSafeInteger(blockSlots) || samples.blockCount > blockSlots) throw new Error('Invalid sample block count');
    if ('shards' in samples) {
      let nextBlock = 0, cells = 0, nextFrame = 0, group = -1, blockShard = 0, groupFirstFrame = 0, groupFrameCount = 0;
      for (const shard of samples.shards) {
        if (shard.group !== group) {
          if (shard.group !== group + 1 || (group >= 0 && (nextBlock !== samples.blockCount || cells !== samples.storedCells))
            || shard.firstFrame !== nextFrame) throw new Error('Invalid sample frame group');
          group = shard.group; groupFirstFrame = shard.firstFrame; groupFrameCount = shard.frameCount;
          nextFrame += shard.frameCount; nextBlock = 0; cells = 0; blockShard = 0;
        }
        if (shard.firstFrame !== groupFirstFrame || shard.frameCount !== groupFrameCount || shard.blockShard !== blockShard++) throw new Error('Invalid sample frame group');
        const channels = shard.frameCount * surface.layers.length;
        const expectedKey = `${prefix}/surfaces/${surface.id}/samples/g${shard.group}-b${shard.blockShard}.bin`;
        const bytes = shard.storedCells * channels * CELL_BYTES;
        if (shard.firstBlock !== nextBlock || shard.storedCells < shard.blockCount || shard.storedCells > shard.blockCount * (SAMPLE_BLOCK_SIZE + 1) ** 2
          || !Number.isSafeInteger(bytes) || shard.bytes !== bytes
          || shard.key !== expectedKey || keys.has(shard.key)) throw new Error('Invalid sample shard');
        nextBlock += shard.blockCount; cells += shard.storedCells; keys.add(shard.key);
        if (!Number.isSafeInteger(nextBlock) || !Number.isSafeInteger(cells)) throw new Error('Sample shard arithmetic overflow');
      }
      if (nextBlock !== samples.blockCount || cells !== samples.storedCells || nextFrame !== expectedFrames) throw new Error('Incomplete sample shard ranges');
    } else {
      let nextFrame = 0;
      for (const group of samples.groups) {
        if (group.firstFrame !== nextFrame) throw new Error('Invalid sample frame group');
        nextFrame += group.frameCount;
        if (!Number.isSafeInteger(nextFrame)) throw new Error('Sample shard arithmetic overflow');
      }
      if (nextFrame !== expectedFrames) throw new Error('Incomplete sample shard ranges');
    }
    if (surface.profiles) {
      const profiles = surface.profiles;
      if (surface.kind !== 'native' || profiles.coverageHash !== surface.coverage.hash || profiles.blockCount !== samples.blockCount || profiles.storedCells !== samples.storedCells) throw new Error('Profile coverage identity mismatch');
      if (manifest.tool.profileDewpointReference !== 'liquid-vapor-pressure') throw new Error('Profile pack requires liquid-vapor-pressure dewpoint reference');
      validateProfileShards(profiles, manifest.frames.length, `${prefix}/surfaces/${surface.id}/profiles`, keys);
    }
  }
  if (owned.size !== layers.size || manifest.layers.some(layer => !owned.has(layer))) throw new Error('Incomplete layer ownership');
  if (manifest.mapData && (!kinds.has('native') || !kinds.has('fine'))) throw new Error('Missing wind surface');
  if (manifest.artifacts.length !== mapFrames.size * renderedLayers(manifest.layers, manifest.descriptors.layers).length) throw new Error('Invalid artifact count');
  const combinations = new Set<string>(), rasterZoom = manifest.artifacts[0]?.maxZoom;
  for (const artifact of manifest.artifacts) {
    const surface = manifest.surfaces.find(item => item.layers.includes(artifact.layer));
    if (artifact.maxZoom !== rasterZoom || (rasterZoom !== undefined && (!manifest.mapData || surface?.kind !== 'fine' || rasterZoom >= surface.coverage.maxZoom))) throw new Error('Invalid raster zoom');
    const combination = `${artifact.layer}/${artifact.frame}`;
    if (!layers.has(artifact.layer) || manifest.descriptors.layers[artifact.layer]?.delivery === 'samples-only' || !mapFrames.has(artifact.frame) || combinations.has(combination)
      || artifact.tilesKey !== `${prefix}/${artifact.layer}/${artifact.frame}.pmtiles` || keys.has(artifact.tilesKey)) throw new Error('Invalid artifact record');
    combinations.add(combination); keys.add(artifact.tilesKey);
  }
}

function validateProfileShards(profiles: ValidatedProfiles, frames: number, prefix: string, keys: Set<string>): void {
  const groups: readonly (NonNullable<ForecastSurfaceV5['profiles']>['groups'][number] | ValidatedFrameGroup)[] = profiles.groups;
  let nextFrame = 0;
  for (const [groupIndex, group] of groups.entries()) {
    if (group.firstFrame !== nextFrame) throw new Error('Invalid profile frame group');
    if ('shards' in group) {
      let nextBlock = 0, cells = 0;
      for (const [blockShard, shard] of group.shards.entries()) {
        const bytes = shard.storedCells * group.frameCount * profiles.recordBytes;
        if (shard.firstBlock !== nextBlock || shard.storedCells < shard.blockCount || shard.storedCells > shard.blockCount * (SAMPLE_BLOCK_SIZE + 1) ** 2
          || !Number.isSafeInteger(bytes) || shard.bytes !== bytes || keys.has(shard.key)
          || shard.key !== `${prefix}/g${groupIndex}-b${blockShard}.bin`) throw new Error('Invalid profile shard');
        nextBlock += shard.blockCount; cells += shard.storedCells; keys.add(shard.key);
        if (!Number.isSafeInteger(nextBlock) || !Number.isSafeInteger(cells)) throw new Error('Profile shard arithmetic overflow');
      }
      if (nextBlock !== profiles.blockCount || cells !== profiles.storedCells) throw new Error('Incomplete profile block ranges');
    }
    nextFrame += group.frameCount;
    if (!Number.isSafeInteger(nextFrame)) throw new Error('Profile shard arithmetic overflow');
  }
  if (nextFrame !== frames) throw new Error('Incomplete profile frame groups');
}

interface SurfaceLayoutBindingV5 { grid: ForecastSurfaceV5['grid']; gridHash: string; coverageHash: string; blockIds: ArrayLike<number> }

export function assertSampleLayoutBindingV5(surface: ForecastSurfaceV5, binding: SurfaceLayoutBindingV5): void {
  assertPackedLayoutBindingV5(surface, binding, surface.samples, CELL_BYTES, surface.layers.length);
}

export function assertProfileLayoutBindingV5(surface: ForecastSurfaceV5, binding: SurfaceLayoutBindingV5): void {
  if (!surface.profiles || surface.kind !== 'native') throw new Error('Profile layout identity mismatch');
  for (const group of surface.profiles.groups) assertPackedLayoutBindingV5(surface, binding, { ...surface.profiles, shards: group.shards, channelCount: group.frameCount }, surface.profiles.recordBytes, 1);
}

function assertPackedLayoutBindingV5(
  surface: ForecastSurfaceV5, binding: SurfaceLayoutBindingV5,
  pack: Pick<ForecastSurfaceV5['samples'], 'coverageHash' | 'blockCount' | 'storedCells' | 'channelCount'> & {
    shards: ForecastSurfaceV5['samples']['shards'] | NonNullable<ForecastSurfaceV5['profiles']>['groups'][number]['shards'];
  }, recordBytes: number, layers: number
): void {
  if (!sameGrid(surface.grid, binding.grid) || surface.gridHash !== binding.gridHash || surface.coverage.hash !== binding.coverageHash
    || pack.coverageHash !== binding.coverageHash || pack.blockCount !== binding.blockIds.length) throw new Error('Sample layout identity mismatch');
  const { width, height, wrapLongitude } = surface.grid, columns = Math.ceil(width / SAMPLE_BLOCK_SIZE), rows = Math.ceil(height / SAMPLE_BLOCK_SIZE);
  let previous = -1, nextBlock = 0, totalCells = 0, group = -1;
  for (const shard of pack.shards) {
    if ('group' in shard && shard.group !== group) {
      if (group >= 0 && (nextBlock !== binding.blockIds.length || totalCells !== pack.storedCells)) throw new Error('Incomplete sample block ranges');
      group = shard.group; previous = -1; nextBlock = 0; totalCells = 0;
    }
    let cells = 0;
    const end = shard.firstBlock + shard.blockCount;
    if (!Number.isSafeInteger(shard.firstBlock) || shard.firstBlock !== nextBlock || !Number.isSafeInteger(shard.blockCount) || shard.blockCount <= 0
      || !Number.isSafeInteger(end) || end > binding.blockIds.length) throw new Error('Sample block range mismatch');
    for (let i = shard.firstBlock; i < end; i++) {
      const id = binding.blockIds[i];
      if (!Number.isSafeInteger(id) || id <= previous || id >= columns * rows) throw new Error('Invalid sample block order');
      previous = id;
      const row = Math.floor(id / columns) * SAMPLE_BLOCK_SIZE, column = (id % columns) * SAMPLE_BLOCK_SIZE;
      const coreWidth = Math.min(SAMPLE_BLOCK_SIZE, width - column);
      const blockWidth = wrapLongitude ? coreWidth + 1 : Math.min(coreWidth + 1, width - column);
      cells += blockWidth * Math.min(SAMPLE_BLOCK_SIZE + 1, height - row);
    }
    const channels = 'frameCount' in shard ? shard.frameCount * layers : pack.channelCount;
    if (!Number.isSafeInteger(cells) || cells !== shard.storedCells || !Number.isSafeInteger(cells * channels * recordBytes)
      || shard.bytes !== cells * channels * recordBytes) throw new Error('Sample block size mismatch');
    nextBlock = end; totalCells += cells;
  }
  if (nextBlock !== binding.blockIds.length || totalCells !== pack.storedCells) throw new Error('Incomplete sample block ranges');
}

export function getProvenanceReference(
  manifest: Pick<ManifestV5, 'model' | 'buildId' | 'source'>
): { key: string; sha256: string } {
  const source = manifest.source;
  const digest = sha256.safeParse(source.provenanceSha256);
  if (source.provenanceKey !== `builds/${manifest.model}/${manifest.buildId}/provenance.json` || !digest.success) {
    throw new Error('Invalid provenance reference');
  }
  return { key: source.provenanceKey, sha256: digest.data };
}

export function computeFreshness(
  manifest: Pick<ManifestV5, 'createdAt' | 'cycle' | 'expiresAt' | 'frames'> & { mapFrameCount?: number },
  nowMs = Date.now()
): Required<FreshnessSummary> {
  const validTimes = renderedFrames(manifest).map(f => Date.parse(f.validTime)).filter(Number.isFinite);
  const earliestMs = validTimes.length > 0 ? Math.min(...validTimes) : Date.parse(manifest.cycle);
  const latestMs = validTimes.length > 0 ? Math.max(...validTimes) : Date.parse(manifest.cycle);
  return {
    ageSeconds: Math.max(0, Math.floor((nowMs - Date.parse(manifest.createdAt)) / 1000)),
    expiresAt: manifest.expiresAt,
    cycle: manifest.cycle,
    cycleAgeSeconds: Math.max(0, Math.floor((nowMs - Date.parse(manifest.cycle)) / 1000)),
    earliestValidTime: new Date(earliestMs).toISOString(),
    latestValidTime: new Date(latestMs).toISOString(),
    horizonRemainingSeconds: Math.max(0, Math.floor((latestMs - nowMs) / 1000)),
    horizonExhausted: latestMs <= nowMs
  };
}

/** Whether two present object references name the same digest and byte length. */
export function sameObjectRef(
  a: { readonly sha256: string; readonly bytes: number },
  b: { readonly sha256: string; readonly bytes: number }
): boolean {
  return a.sha256 === b.sha256 && a.bytes === b.bytes;
}

/** Raster consumers use the ordered map prefix. */
export function renderedFrames(manifest: { frames: ManifestV5['frames']; mapFrameCount?: number }): ManifestV5['frames'] {
  return manifest.mapFrameCount !== undefined ? manifest.frames.slice(0, manifest.mapFrameCount) : manifest.frames;
}

export function surfaceFrameCount(manifest: Pick<ManifestV5, 'frames' | 'mapFrameCount'>, surface: Pick<ForecastSurfaceV5, 'kind'>): number {
  return surface.kind === 'fine' ? manifest.mapFrameCount ?? manifest.frames.length : manifest.frames.length;
}
