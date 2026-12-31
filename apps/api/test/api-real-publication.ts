/** Publications over each configured product's real bundled coverage, for API serving tests. */
import { createHash } from 'node:crypto';
import {
  createRecipeIdentity, createWholeDomainDescriptors, encodeSparseCoverage, gridToGeographic, isCovered, layerSurface, manifestV5Schema,
  mapFrameCount, renderedLayers, SAMPLE_BLOCK_SIZE, sourceIntervalHours, type ForecastSurfaceV5, type ManifestV5, type ProductDefinition
} from '@av/contracts';
import { prepareShardedSamplePackLayout } from '@av/records/sample-pack';
import { describeSparseCoverage, loadCoverage } from '../../batch/src/coverage';
import { loadBundledFineCoverage, nativeSparseMask, wholeDomainPlan } from '../../batch/src/whole-domain/coverage';

const loaded = new Map<string, ReturnType<typeof load>>();
async function load(product: ProductDefinition, kind: 'fine' | 'native') {
  const fine = kind === 'fine' ? await loadBundledFineCoverage(product, wholeDomainPlan(product)!) : undefined;
  const mask = fine?.mask ?? nativeSparseMask(await loadCoverage(product));
  return { mask, description: fine ?? describeSparseCoverage(mask, product) };
}
/** A product's real fine or native coverage mask and descriptor, loaded once per process; callers must not mutate it. */
export function realCoverage(product: ProductDefinition, kind: 'fine' | 'native') {
  const key = `${product.modelId}:${kind}`;
  if (!loaded.has(key)) loaded.set(key, load(product, kind));
  return loaded.get(key)!;
}

/** A surface split into four frame groups with zero-filled shards, its coverage objects and one covered sample point. */
async function realSurface(product: ProductDefinition, kind: 'fine' | 'native', prefix: string) {
  const { mask, description } = await realCoverage(product, kind);
  const layers = product.layers.filter(layer => layerSurface(layer) === kind);
  const frames = kind === 'fine' ? mapFrameCount(product) : product.frameHours.length, channels = frames * layers.length;
  const shards: Extract<ForecastSurfaceV5['samples'], { format: 'frame-group-block-shards-v1' }>['shards'] = [];
  for (let group = 0, firstFrame = 0; group < 4; group++) {
    const frameCount = Math.floor(frames * (group + 1) / 4) - firstFrame;
    const layout = prepareShardedSamplePackLayout(mask.grid, mask.coverage.blockIds, frameCount * layers.length);
    shards.push(...layout.shards.map((shard, blockShard) => ({
      group, firstFrame, frameCount, blockShard, firstBlock: shard.firstBlock, blockCount: shard.blockCount,
      storedCells: shard.byteLength / (frameCount * layers.length * 5), bytes: shard.byteLength,
      key: `${prefix}/surfaces/${kind}/samples/g${group}-b${blockShard}.bin`, sha256: 'd'.repeat(64)
    })));
    firstFrame += frameCount;
  }
  const layout = prepareShardedSamplePackLayout(mask.grid, mask.coverage.blockIds, channels);
  const gridHash = description.descriptor.gridHash, coverageHash = description.hash;
  const terrain = kind === 'fine' ? { dataId: 'e'.repeat(64), key: `terrain/prepared/${'e'.repeat(64)}/manifest.json`, sha256: 'e'.repeat(64),
    verticalDatum: 'EGM2008' as const, surface: 'DSM' as const, gridHash, coverageHash, layoutVersion: 1 as const } : undefined;
  const surface: ForecastSurfaceV5 = {
    id: kind, kind, grid: mask.grid, gridHash, layers,
    coverage: { id: product.coverageId, hash: coverageHash, maskKey: `coverage/${coverageHash}/manifest.json`, maxZoom: product.maxNativeZoom, gridHash },
    samples: { format: 'frame-group-block-shards-v1', blockSize: SAMPLE_BLOCK_SIZE, channelOrder: 'frame-then-layer', channelCount: channels,
      coverageHash, blockCount: layout.blockCount, storedCells: layout.storedCells, shards },
    ...(terrain ? { terrain } : {})
  };
  const objects = new Map<string, unknown>([[`coverage/${coverageHash}/manifest.json`, description.bytes],
    [`coverage/${coverageHash}/sparse.bin`, encodeSparseCoverage(mask.coverage)], [`coverage/${coverageHash}/tiles.bin`, mask.tiles]]);
  return { surface, objects, samplePoint: coveredPoint(mask, layout), shardInfo: new Map(shards.map(({ key, bytes, sha256 }) => [key, { bytes, sha256 }])) };
}

function coveredPoint(mask: Parameters<typeof isCovered>[0], layout: ReturnType<typeof prepareShardedSamplePackLayout>) {
  for (let i = 0; i < layout.blockCount; i++) {
    const block = layout.block(i);
    for (let y = 0; y < block.height; y++) for (let x = 0; x < block.width; x++) {
      const point = gridToGeographic(mask.grid, block.column + x, block.row + y);
      if (point && isCovered(mask, point.lat, point.lon)) return point;
    }
  }
  throw new Error('No covered sparse cell');
}

/** A complete retained publication of `product` at `now`: objects by key, shard sizes and digests, and a covered fine sample point. */
export async function realPublication(product: ProductDefinition, buildId: string, now: number) {
  const prefix = `builds/${product.modelId}/${buildId}`, cycle = new Date(now).toISOString(), expiresAt = new Date(now + 60_000).toISOString();
  const kinds = product.layers.some(layer => layerSurface(layer) === 'native') ? ['fine', 'native'] as const : ['fine'] as const;
  const surfaces = await Promise.all(kinds.map(kind => realSurface(product, kind, prefix)));
  const objects = new Map(surfaces.flatMap(surface => [...surface.objects])), shards = new Map(surfaces.flatMap(surface => [...surface.shardInfo]));
  const hour = (h: number) => new Date(now + h * 3_600_000).toISOString();
  const frames: ManifestV5['frames'] = product.frameHours.map(h => ({
    id: `f${String(h).padStart(3, '0')}`, validTime: hour(h), intervalStart: hour(h - sourceIntervalHours(product, h)), intervalEnd: hour(h) }));
  const artifacts = frames.slice(0, mapFrameCount(product)).flatMap(frame => renderedLayers(product.layers).map(layer =>
    ({ layer, frame: frame.id, tilesKey: `${prefix}/${layer}/${frame.id}.pmtiles`, tilesSha256: 'f'.repeat(64) })));
  const provenanceKey = `${prefix}/provenance.json`, provenance = new TextEncoder().encode(JSON.stringify({ version: 2, model: product.modelId, buildId, cycle,
    frames: frames.map(frame => ({ frame: frame.id, hour: Number(frame.id.slice(1)), key: `${prefix}/provenance/${frame.id}.json`, bytes: 1, sha256: 'a'.repeat(64) })) }));
  const descriptors = createWholeDomainDescriptors(product);
  const manifest = manifestV5Schema.parse({
    version: 5, model: product.modelId, buildId, cycle, createdAt: cycle, expiresAt, descriptors, recipe: createRecipeIdentity(product, 'a'.repeat(64)),
    method: { id: Object.keys(descriptors.methods).join('+'), hash: 'a'.repeat(64) }, frames, mapFrameCount: mapFrameCount(product), layers: product.layers,
    artifacts, surfaces: surfaces.map(surface => surface.surface), tool: { useStoredMslNoLift: true }, palettes: descriptors.palettes.map(palette => palette.id), metrics: {},
    source: { provider: product.source.modelFamily.toUpperCase(), provenanceKey, provenanceSha256: createHash('sha256').update(provenance).digest('hex') }
  });
  const manifestKey = `${prefix}/manifest.json`;
  objects.set(manifestKey, new TextEncoder().encode(JSON.stringify(manifest)));
  objects.set(provenanceKey, provenance);
  objects.set(`catalog/${product.modelId}/latest.json`, { version: 1, model: product.modelId, latestBuildId: buildId, retained: [{ buildId, manifestKey, cycle, expiresAt }] });
  return { manifest, manifestKey, objects, shards, samplePoint: surfaces[0]!.samplePoint };
}
