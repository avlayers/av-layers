import { getProduct } from '@av/contracts/models';
import { CELL_BYTES, clientLatestSchema, computeFreshness, createRecipeIdentity, createWholeDomainDescriptors, getProvenanceReference,
  latestV5Schema, layerSurface, manifestV5Schema, PALETTES, planWholeDomainGrid,
  renderedLayers, SAMPLE_BLOCK_SIZE, validateArtifactRecordsV5, type ClientManifestV5, type ManifestV5 } from '@av/contracts';
import type { ForecastClient, PinnedBuild } from '@av/client';
import { RollbackHistory } from '@av/client/rollback';

/** Preserve ForecastClient's withdrawal observations when a test supplies discovery responses. */
export function mockDiscovery(catalog: ForecastClient['catalog'], latest: ForecastClient['latest']) {
  const rollbacks = new RollbackHistory();
  return {
    rollbacks,
    async catalog(...args: Parameters<typeof catalog>) {
      const rows = await catalog(...args);
      for (const row of rows) if (row.available) rollbacks.observe(row, Date.now());
      return rows;
    },
    async latest(...args: Parameters<typeof latest>) {
      const build = await latest(...args);
      if (!build.fromDevice) rollbacks.observe({ model: build.manifest.model, latestBuildId: build.manifest.buildId, rolledBackFrom: build.rolledBackFrom, activation: build.activation }, Date.now());
      return build;
    }
  };
}

export const FIXTURE_BUILD_ID = '20261030T000000Z-00000000-0000-4000-8000-000000000000';
const DEFAULT_CYCLE = '2026-10-30T00:00:00.000Z';
const DEFAULT_CREATED_AT = '2026-10-30T00:00:01.000Z';
const DEFAULT_EXPIRES_AT = '2026-11-01T00:00:01.000Z';
const ZERO_HASH = '0'.repeat(64);
const DEFAULT_FRAMES: ManifestV5['frames'] = [3, 6, 9, 12, 15, 18, 21, 24].map(hour => ({
  id: `f${String(hour).padStart(3, '0')}`,
  validTime: new Date(Date.parse(DEFAULT_CYCLE) + hour * 3_600_000).toISOString(),
  intervalStart: new Date(Date.parse(DEFAULT_CYCLE) + (hour - 3) * 3_600_000).toISOString(),
  intervalEnd: new Date(Date.parse(DEFAULT_CYCLE) + hour * 3_600_000).toISOString()
}));

/**
 * Descriptors that draw precip-rate as image tiles on the native surface. No published build does this
 * any more; the tests use it as the one native layer with tiles, to cover surface-owned tile zooms.
 */
export function nativeTileDescriptors(model: ManifestV5['model'] = 'gfs'): Pick<ManifestV5, 'descriptors'> {
  const descriptors = createWholeDomainDescriptors(getProduct(model) ?? getProduct('gfs')!);
  const { delivery: _delivery, ...rain } = descriptors.layers['precip-rate']!;
  return { descriptors: { ...descriptors, layers: { ...descriptors.layers, 'precip-rate': { ...rain, palette: 'rain' } }, palettes: [...descriptors.palettes, { ...PALETTES.rain, edges: [...PALETTES.rain.edges], colors: [...PALETTES.rain.colors] }] } };
}

/**
 * A build with no raster artifacts, as builds publish once lift rasters stop: both lift layers `samples-only` with their
 * palette kept, numeric map-data, no `tool.liftRenderStyle`, and so no artifacts and no tile templates.
 */
export function rasterFreeManifest(overrides: Partial<ManifestV5> = {}): ManifestV5 {
  const descriptors = createWholeDomainDescriptors(getProduct(overrides.model ?? 'gfs') ?? getProduct('gfs')!);
  const manifest = fixtureManifestV5({ descriptors, mapData: { sha256: 'c'.repeat(64), bytes: 1024 }, ...overrides });
  if (manifest.artifacts.length || renderedLayers(manifest.layers, manifest.descriptors.layers).length) throw new Error('fixture renders raster tiles');
  return manifest;
}

/** Block ranges whose shards stay within the 64 MiB shard limit. */
function blockShards(blockCount: number, blockBytes: number): { firstBlock: number; blocks: number }[] {
  const perShard = Math.max(1, Math.floor(64 * 1024 * 1024 / blockBytes));
  return Array.from({ length: Math.ceil(blockCount / perShard) }, (_, i) => ({ firstBlock: i * perShard, blocks: Math.min(perShard, blockCount - i * perShard) }));
}

/** Whole-domain publication metadata for browser and discovery tests. */
export function fixtureManifestV5(overrides: Partial<ManifestV5> = {}): ManifestV5 {
  const model = overrides.model ?? 'gfs';
  const product = getProduct(model) ?? getProduct('gfs')!;
  const buildId = overrides.buildId ?? FIXTURE_BUILD_ID, prefix = `builds/${model}/${buildId}`;
  const frames = overrides.frames ?? structuredClone(DEFAULT_FRAMES);
  const layers = overrides.layers ?? ['usable-lift-msl', 'usable-lift-agl', 'precip-rate'];
  const count = overrides.mapFrameCount ?? frames.length;
  const descriptors = overrides.descriptors ?? createWholeDomainDescriptors(product);
  const grids = planWholeDomainGrid(product.grid, Math.min(product.terrainSubdivisionFactor ?? 2, 2));
  const surfaces = (['native', 'fine'] as const).flatMap(kind => {
    const selected = layers.filter(layer => layerSurface(layer) === kind);
    if (!selected.length) return [];
    const id = `${model}-${kind}`, grid = grids[kind], hash = (kind === 'native' ? 'a' : 'b').repeat(64);
    const blockCount = Math.ceil(grid.width / SAMPLE_BLOCK_SIZE) * Math.ceil(grid.height / SAMPLE_BLOCK_SIZE);
    const surfaceFrames = kind === 'fine' ? count : frames.length;
    const channelCount = selected.length * surfaceFrames;
    return [{
      id, kind, grid, gridHash: hash,
      coverage: { id, hash, gridHash: hash, maskKey: `coverage/${hash}/manifest.json`, maxZoom: kind === 'fine' ? 9 : 7 },
      layers: selected,
      samples: {
        format: 'frame-group-block-shards-v1' as const, blockSize: SAMPLE_BLOCK_SIZE, channelOrder: 'frame-then-layer' as const,
        channelCount, coverageHash: hash, blockCount, storedCells: blockCount,
        shards: blockShards(blockCount, channelCount * CELL_BYTES).map(({ firstBlock, blocks }, index) => ({
          group: 0, firstFrame: 0, frameCount: surfaceFrames, blockShard: index, firstBlock, blockCount: blocks, storedCells: blocks,
          bytes: blocks * channelCount * CELL_BYTES, key: `${prefix}/surfaces/${id}/samples/g0-b${index}.bin`, sha256: hash }))
      },
      ...(kind === 'fine' ? { terrain: { dataId: hash, key: `terrain/prepared/${hash}/manifest.json`, sha256: hash,
        verticalDatum: 'EGM2008', surface: 'DSM', gridHash: hash, coverageHash: hash, layoutVersion: 1 as const } } : {})
    }];
  });
  const artifacts = frames.slice(0, count).flatMap(frame => renderedLayers(layers, descriptors.layers).map(layer => ({
    layer, frame: frame.id, tilesKey: `${prefix}/${layer}/${frame.id}.pmtiles`, tilesSha256: 'a'.repeat(64)
  })));
  const manifest = manifestV5Schema.parse({
    version: 5,
    model,
    buildId,
    cycle: DEFAULT_CYCLE,
    createdAt: DEFAULT_CREATED_AT,
    expiresAt: DEFAULT_EXPIRES_AT,
    palettes: descriptors.palettes.map(palette => palette.id),
    metrics: {},
    ...(surfaces.length === 2 ? { mapData: { sha256: 'c'.repeat(64), bytes: 1024 } } : {}),
    tool: { useStoredMslNoLift: true },
    ...overrides,
    frames,
    layers,
    descriptors,
    surfaces: overrides.surfaces ?? surfaces,
    artifacts: overrides.artifacts ?? artifacts,
    recipe: overrides.recipe ?? createRecipeIdentity(product, 'a'.repeat(64)),
    method: overrides.method ?? { hash: ZERO_HASH, id: [...new Set(layers.map(layer => descriptors.layers[layer].methodId))].join('+') },
    source: { model: 'gfs', provider: 'NOAA', provenanceSha256: ZERO_HASH, ...overrides.source, provenanceKey: `${prefix}/provenance.json` }
  });
  validateArtifactRecordsV5(manifest);
  getProvenanceReference(manifest);
  return manifest;
}

export function fixtureLatest<M extends ClientManifestV5 = ManifestV5>(manifest: M = fixtureManifestV5() as M, baseUrl = 'https://api.test') {
  return clientLatestSchema.parse({
    pointer: { version: 1, model: manifest.model, latestBuildId: manifest.buildId, retained: [{ buildId: manifest.buildId, manifestKey: `builds/${manifest.model}/${manifest.buildId}/manifest.json`, cycle: manifest.cycle, expiresAt: manifest.expiresAt }] },
    manifest,
    templates: Object.fromEntries(renderedLayers(manifest.layers, manifest.descriptors.layers).map(layer => [layer,
      `${baseUrl}/tiles/${manifest.model}/${manifest.buildId}/${layer}/{frame}/{z}/{x}/{y}.webp`])),
    freshness: computeFreshness(manifest, Date.parse(manifest.createdAt))
  }) as Omit<ReturnType<typeof latestV5Schema.parse>, 'manifest'> & { manifest: M };
}

export function fixtureBuild(overrides: Partial<ManifestV5> = {}, baseUrl = 'https://api.test'): Omit<PinnedBuild, 'manifest'> & { manifest: ManifestV5 } {
  const { manifest, templates } = fixtureLatest(fixtureManifestV5(overrides), baseUrl);
  return { manifest: manifest!, templates: templates! as PinnedBuild['templates'], expiresAtMs: Date.parse(manifest!.expiresAt) };
}

/** A pinned build of `rasterFreeManifest`: no artifacts and no tile templates. */
export function rasterFreeBuild(overrides: Partial<ManifestV5> = {}, baseUrl = 'https://api.test'): Omit<PinnedBuild, 'manifest'> & { manifest: ManifestV5 } {
  const { manifest, templates } = fixtureLatest(rasterFreeManifest(overrides), baseUrl);
  return { manifest: manifest!, templates: templates! as PinnedBuild['templates'], expiresAtMs: Date.parse(manifest!.expiresAt) };
}
