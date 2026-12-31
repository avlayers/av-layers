import { getProduct } from '@av/contracts/models';
import { CELL_BYTES, PROFILE_HEADER_BYTES, PROFILE_LEVEL_BYTES, PROFILE_PACK_FORMAT, SAMPLE_BLOCK_SIZE, gridToGeographic, mapFrameCount, profileResponseSchema, sampleResponseV5Schema, sourceIntervalHours,
  validateArtifactRecordsV5, type LayerId, type ManifestV5, type ProfileResponse } from '@av/contracts';
import type { PinnedBuild, SamplePayload } from '@av/client';
import { deriveSoaringViews } from '@av/soaring';
import { fixtureBuild, fixtureManifestV5 } from './forecast-fixture';

const PROFILE_LEVELS = 4;
interface PointBuildOptions {
  frameHours?: readonly number[];
  mapFrameCount?: number;
  profiles?: boolean;
  profileLevels?: number;
  /** Frame counts of the native profile groups, in frame order (default: one group of every frame). */
  profileGroups?: readonly number[];
  /** Frames per native sample group (default: one group of every frame). */
  sampleGroupFrames?: number;
  layers?: readonly LayerId[];
  descriptors?: ManifestV5['descriptors'];
}

type StoredPinnedBuild = Omit<PinnedBuild, 'manifest'> & { manifest: ManifestV5 };

/** GFS fields on a tiny grid with selectable surfaces and frame axes. */
export function fixturePointBuild(options: PointBuildOptions = {}): StoredPinnedBuild {
  const product = getProduct('gfs')!, cycle = Date.parse(fixtureManifestV5().cycle);
  const frameHours = options.frameHours ?? product.frameHours;
  const count = options.mapFrameCount ?? mapFrameCount({ frameHours, mapEndHour: product.mapEndHour });
  const frames = frameHours.map(hour => ({ id: `f${String(hour).padStart(3, '0')}`,
    validTime: new Date(cycle + hour * 3600000).toISOString(), intervalEnd: new Date(cycle + hour * 3600000).toISOString(),
    intervalStart: new Date(cycle + (hour - sourceIntervalHours(product, hour)) * 3600000).toISOString() }));
  const build = fixtureBuild({ mapData: undefined, frames, mapFrameCount: count, layers: [...(options.layers ?? product.layers)], ...(options.descriptors ? { descriptors: options.descriptors } : {}) });
  const prefix = `builds/gfs/${build.manifest.buildId}`;
  if (options.sampleGroupFrames) groupNativeSamples(build.manifest, prefix, options.sampleGroupFrames);
  if (options.profiles) attachProfiles(build.manifest, prefix, options.profileLevels, options.profileGroups);
  if (options.sampleGroupFrames || options.profileGroups) validateArtifactRecordsV5(build.manifest);
  return build;
}

/** Split the native sample shards into groups of `size` frames, as a multi-shard build publishes them. */
function groupNativeSamples(manifest: ManifestV5, prefix: string, size: number): void {
  const native = manifest.surfaces.find(surface => surface.kind === 'native');
  if (!native) return;
  const blocks = native.samples.shards.filter(shard => shard.group === 0), layers = native.layers.length, shards = [];
  for (let group = 0, firstFrame = 0; firstFrame < manifest.frames.length; group++, firstFrame += size) {
    const frameCount = Math.min(size, manifest.frames.length - firstFrame);
    shards.push(...blocks.map(shard => ({ ...shard, group, firstFrame, frameCount, bytes: shard.storedCells * frameCount * layers * CELL_BYTES,
      key: `${prefix}/surfaces/${native.id}/samples/g${group}-b${shard.blockShard}.bin` })));
  }
  native.samples = { ...native.samples, shards };
}

/** Declare a native profile pack without the artifact bookkeeping the builder never serves. */
function attachProfiles(manifest: ManifestV5, prefix: string, levels = PROFILE_LEVELS, sizes: readonly number[] = [manifest.frames.length]): void {
  const native = manifest.surfaces.find(surface => surface.kind === 'native');
  if (!native) return;
  const recordBytes = PROFILE_HEADER_BYTES + levels * PROFILE_LEVEL_BYTES;
  const totalBlocks = native.samples.blockCount;
  let firstFrame = 0;
  const groups = sizes.map((frames, group) => {
    const shardBlocks = Math.max(1, Math.floor((64 * 1024 * 1024) / (frames * recordBytes)));
    const shards = [];
    for (let firstBlock = 0, index = 0; firstBlock < totalBlocks; index++) {
      const blockCount = Math.min(shardBlocks, totalBlocks - firstBlock);
      shards.push({ firstBlock, blockCount, storedCells: blockCount, bytes: blockCount * frames * recordBytes,
        key: `${prefix}/surfaces/${native.id}/profiles/g${group}-b${index}.bin`, sha256: 'a'.repeat(64) });
      firstBlock += blockCount;
    }
    firstFrame += frames;
    return { firstFrame: firstFrame - frames, frameCount: frames, shards };
  });
  native.profiles = {
    format: PROFILE_PACK_FORMAT, blockSize: SAMPLE_BLOCK_SIZE, levelCount: levels, recordBytes,
    coverageHash: native.coverage.hash, blockCount: native.samples.blockCount, storedCells: native.samples.storedCells, groups
  };
  manifest.tool = { ...manifest.tool, profileDewpointReference: 'liquid-vapor-pressure' };
}

/** Profile-backed tiny GFS grid. */
export function fixtureProfileBuild(options: Omit<PointBuildOptions, 'profiles'> = {}): StoredPinnedBuild {
  return fixturePointBuild({ ...options, profiles: true });
}

/** Earlier GFS schedule to 168 h: hourly to 24 h, then 3-hourly. */
const OUTLOOK_HOURS = [...Array.from({ length: 24 }, (_, i) => i + 1), ...Array.from({ length: 48 }, (_, i) => 27 + i * 3)];

/**
 * Earlier GFS run to 168 h with the map ending at 72 h (40 map frames, 32 outlook frames), published as 40 one-frame map shards and
 * 8 four-frame tail shards: one profile group per shard, and native samples in 24-frame groups.
 */
export function outlookPointBuild(options: Omit<PointBuildOptions, 'frameHours' | 'mapFrameCount' | 'profileGroups' | 'sampleGroupFrames'> = {}): StoredPinnedBuild {
  return fixturePointBuild({ ...options, frameHours: OUTLOOK_HOURS, mapFrameCount: 40, profileGroups: [...Array<number>(40).fill(1), ...Array<number>(8).fill(4)], sampleGroupFrames: 24 });
}

/** GFS hours since every map went hourly: hourly to 72 h, then 3-hourly points to 168 h. */
const HOURLY_OUTLOOK_HOURS = [...Array.from({ length: 72 }, (_, i) => i + 1), ...Array.from({ length: 32 }, (_, i) => 75 + i * 3)];

/** GFS to 168 h with 72 hourly map frames in one-frame shards and 32 outlook frames in 8 four-frame shards. */
export function hourlyOutlookPointBuild(options: Omit<PointBuildOptions, 'frameHours' | 'mapFrameCount' | 'profileGroups' | 'sampleGroupFrames'> = {}): StoredPinnedBuild {
  return fixturePointBuild({ ...options, frameHours: HOURLY_OUTLOOK_HOURS, mapFrameCount: 72, profileGroups: [...Array<number>(72).fill(1), ...Array<number>(8).fill(4)], sampleGroupFrames: 24 });
}

const retainedHours = [...Array.from({ length: 24 }, (_, i) => i + 1), ...Array.from({ length: 120 }, (_, i) => 27 + i * 3)];

/** Retained GFS publication with a 24-hour map prefix and 384-hour native horizon. */
export function retainedPointBuild(): StoredPinnedBuild {
  return fixturePointBuild({ frameHours: retainedHours, mapFrameCount: 24 });
}

/** Retained GFS publication whose native surface also serves column profiles. */
export function retainedProfileBuild(): StoredPinnedBuild {
  return fixtureProfileBuild({ frameHours: retainedHours, mapFrameCount: 24 });
}

/** Reply only with requested cells; fine fields become unavailable outside the map prefix. */
export function fixturePointSample(build: PinnedBuild, input: string): SamplePayload {
  const m = build.manifest;
  const url = new URL(input), frames = url.searchParams.get('frame')!.split(','), layers = url.searchParams.get('layers')!.split(',') as LayerId[];
  const values = FIXTURE_LAYER_VALUES;
  return sampleResponseV5Schema.parse({ version: 5, model: m.model, buildId: m.buildId,
    lat: Number(url.searchParams.get('lat')), lon: Number(url.searchParams.get('lon')), method: m.method, source: m.source, expiresAt: m.expiresAt,
    surfaces: m.surfaces.map(({ id, kind, layers, coverage }) => ({ id, kind, layers, coverage })),
    frames: m.frames.filter(frame => frames.includes(frame.id)).map(frame => ({ ...frame, layers: Object.fromEntries(layers.map(layer => {
      const owner = m.surfaces.find(surface => surface.layers.includes(layer))!;
      const unavailable = owner.kind === 'fine' && m.frames.indexOf(frame) >= (m.mapFrameCount ?? m.frames.length);
      return [layer, { value: unavailable ? null : values[layer] ?? 0, status: unavailable ? 'unavailable' : 'valid',
        support: 0, interpolated: false, surfaceId: owner.id }];
    })) })) });
}

const FIXTURE_LAYER_VALUES: Partial<Record<LayerId, number>> = { 'usable-lift-msl': 2000, 'usable-lift-agl': 500,
  'thermal-velocity': 2, 'thermal-top-msl': 2500, 'surface-lcl-msl': 3000, 'cloud-cover-total': 0,
  'wind-10m-u': 3, 'wind-10m-v': 4, 'bl-mean-wind-u': 2, 'bl-mean-wind-v': 1 };

/** Native profile column served for the same tiny grid as the scalar fixture. */
export function fixtureProfileResponse(build: PinnedBuild, input: string): ProfileResponse {
  const m = build.manifest;
  const native = m.surfaces.find(surface => surface.kind === 'native');
  if (!native?.profiles) throw new Error('Profile fixture requires a native profile pack');
  const url = new URL(input), frames = url.searchParams.get('frame')!.split(','), layers = url.searchParams.get('layers')!.split(',') as LayerId[];
  const point = gridToGeographic(native.grid, 0, 0);
  const levels = [
    { pressureHpa: 900, heightM: 1800, temperatureC: 12, dewPointC: 2, uWindMps: 3, vWindMps: 4, omegaPaS: -0.1 },
    { pressureHpa: 850, heightM: 2400, temperatureC: 8, dewPointC: 0, uWindMps: 4, vWindMps: 5, omegaPaS: -0.2 },
    { pressureHpa: 800, heightM: 3000, temperatureC: 4, dewPointC: -2, uWindMps: 6, vWindMps: 6, omegaPaS: -0.3 },
    { pressureHpa: 750, heightM: 3600, temperatureC: 0, dewPointC: -6, uWindMps: 8, vWindMps: 7, omegaPaS: -0.4 }
  ];
  const derived = { ...deriveSoaringViews({ terrainM: 1500, thermalTopM: 2500, thermalVelocityMps: 2, thermalTopRhPercent: 55,
    surfaceLclM: 3000, mixedLayerLclM: 2900, effectiveCloudLimitM: 2800, wind10mU: 3, wind10mV: 4,
    blMeanWindU: 2, blMeanWindV: 1, blTopWindU: 5, blTopWindV: 5 }), usableLiftTopV2M: 2500, mixedLayerLclM: 2900, effectiveCloudLimitM: 2800 };
  return profileResponseSchema.parse({ version: 1, model: m.model, buildId: m.buildId, cycle: m.cycle, createdAt: m.createdAt,
    expiresAt: m.expiresAt, lat: Number(url.searchParams.get('lat')), lon: Number(url.searchParams.get('lon')),
    method: m.method, source: m.source, cell: point ? { index: 0, lat: point.lat, lon: point.lon, surfaceId: native.id } : null,
    frames: m.frames.filter(frame => frames.includes(frame.id)).map(frame => ({ ...frame,
      layers: Object.fromEntries(layers.map(layer => [layer, { value: FIXTURE_LAYER_VALUES[layer] ?? 0, status: 'valid',
        support: 0, interpolated: false, surfaceId: native.id }])),
      profile: { modelTerrainM: 1500, surfacePressureHpa: 910, status: 'valid' as const, levels },
      derived })) });
}

/** Fetch stub that answers both point routes of a v5 build. */
export function fixturePointFetch(build: PinnedBuild, input: string): unknown {
  return new URL(input).pathname.endsWith('/profile') ? fixtureProfileResponse(build, input) : fixturePointSample(build, input);
}
