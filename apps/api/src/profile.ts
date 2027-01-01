/** Serve bounded profiles and scalar diagnostics from one covered native cell. */
import {
  CELL_BYTES, MAX_SAMPLE_RANGE_BYTES, sampleStatusName, MAX_POINT_RESPONSE_BYTES, estimateProfileResponseBytes,
  prepareGridGeometry, sha256Hex, SUPPORT_CLOUD_CAPPED, SUPPORT_CUMULUS, SUPPORT_OVERDEVELOPED,
  TERRAIN_COLUMN_PARAMETERS, type LayerId, type ManifestV5, type StoredModelPointer
} from '@av/contracts';
import { donorPlan, profileDonor } from '@av/records/sampler';
import { packedCellsFromRange, packedRecordsFromRange, planShardedPackedSample } from '@av/records/sample-pack';
import { PROFILE_DERIVED_LAYERS, readProfileRecord, type NativeProfile } from '@av/records/profile-pack';
import { publishedReduction, sampleCells, type SamplePlan } from '@av/contracts/sample-reduction';
import {
  deriveSoaringViews, nativeColumnCloudDiagnostics,
  nativeColumnHumidityAtHeight, nativeColumnWindAtHeight
} from '@av/soaring';
import { openPointCoverage, type ResolvedSparseCoverage } from './coverage';
import { ByteCache, countCacheHit, ISOLATE_CACHE_BUDGETS, MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST, perBucket, reserveAllocation, waitFor, type WaitContext } from './resources';
import { cached, canonicalRequest, mapCacheRepresentation, response } from './http';
import { fail } from './problem';
import { readPackedRanges, type PackedRange } from './packed-ranges';
import { optionalMapData, servedSource } from './publication';
import { readPointCoordinates, sampleChannelGroups, selectSampleFields } from './point-query';
import { matchStorageBytes, storeStorageBytes } from './storage-cache';
import { readPointFineTerrainM } from './wind-data';

interface ReadJob extends PackedRange { apply(bytes: Uint8Array): void }
interface CachedDonorFrame {
  layers: Record<string, unknown>;
  profile: NativeProfile;
  derived: Record<string, unknown>;
}
const PROFILE_DIAGNOSTIC_VERSION = 'profile-v7';
const PROFILE_CACHE_ENTRIES = 64;
const donorProfiles = new WeakMap<R2Bucket, ByteCache<string, Uint8Array>>();
function decodeDonorFrames(bytes: Uint8Array, expectedFrames: number): CachedDonorFrame[] | undefined {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    return Array.isArray(parsed) && parsed.length === expectedFrames ? parsed as CachedDonorFrame[] : undefined;
  } catch {
    return undefined;
  }
}
const NATIVE_SOARING_METHOD_VERSION = /^native-soaring(?:-[a-z0-9-]+)?-v(\d+)$/;
function usesStoredCloudFlags(m: ManifestV5): boolean {
  const layer = m.descriptors.layers['thermal-velocity'];
  const match = NATIVE_SOARING_METHOD_VERSION.exec(layer?.methodId ?? '');
  return !!layer?.supportsLiftFlags && match !== null && Number(match[1]) >= 3;
}

function buildDonorFrames(
  frames: Readonly<ManifestV5['frames']>,
  values: Map<string, Record<string, unknown>>,
  allValues: Map<string, Record<string, { value: number | null; status: string; support: number }>>,
  columns: Map<string, NativeProfile>,
  storedCloudFlags: boolean
): CachedDonorFrame[] {
  return frames.map(frame => {
    const column = columns.get(frame.id)!, fields = values.get(frame.id)!, fullFields = allValues.get(frame.id)!;
    const value = (layer: LayerId): number | null => {
      const sample = fullFields[layer];
      return sample?.status === 'valid' ? sample.value : null;
    };
    const native = { terrainM: column.modelTerrainM ?? NaN, surfacePressureHpa: column.surfacePressureHpa, surfaceTemperatureC: value('sfc-temp-c') ?? NaN,
      surfaceDewPointC: value('sfc-dewpoint-c'), pblHeightM: value('pbl-height-agl'),
      wind10mU: value('wind-10m-u'), wind10mV: value('wind-10m-v'),
      levels: column.levels.map(level => ({ ...level, heightM: level.heightM ?? NaN, temperatureC: level.temperatureC ?? NaN,
        dewPointC: Number.isFinite(level.dewPointC) ? level.dewPointC : null,
        uMps: level.uWindMps, vMps: level.vWindMps })) };
    const storedTopM = value('thermal-top-msl'), terrainM = column.modelTerrainM, thermalVelocityMps = value('thermal-velocity');
    // V1 stores whole-metre terrain alongside the Float32 scalar top.
    const thermalTopM = storedTopM !== null && terrainM !== null && Math.round(storedTopM) === terrainM && (storedTopM < terrainM || (thermalVelocityMps ?? 0) <= 0)
      ? terrainM : storedTopM;
    const hasConvectiveTop = thermalTopM !== null && terrainM !== null && (thermalTopM > terrainM || (thermalTopM === terrainM && (thermalVelocityMps ?? 0) > 0));
    const layerTop = terrainM === null ? null : hasConvectiveTop ? thermalTopM
      : native.pblHeightM !== null && native.pblHeightM >= 0 ? terrainM + native.pblHeightM : thermalTopM === terrainM ? terrainM : null;
    const thermalTopRhPercent = thermalTopM !== null && terrainM !== null && thermalTopM >= terrainM
      ? nativeColumnHumidityAtHeight(native, thermalTopM) : null;
    const cloud = nativeColumnCloudDiagnostics(native, layerTop), wind = nativeColumnWindAtHeight(native, layerTop);
    const derived = deriveSoaringViews({ terrainM, thermalTopM, thermalVelocityMps,
      thermalTopRhPercent, surfaceLclM: value('surface-lcl-msl'), mixedLayerLclM: cloud.mixedLayerLclM,
      effectiveCloudLimitM: cloud.effectiveCloudLimitM, wind10mU: native.wind10mU, wind10mV: native.wind10mV,
      blMeanWindU: value('bl-mean-wind-u'), blMeanWindV: value('bl-mean-wind-v'), blTopWindU: wind.blTopWindU, blTopWindV: wind.blTopWindV });
    const thermalVelocity = fullFields['thermal-velocity'];
    const flag = (recomputed: boolean | null, bit: number): boolean | null =>
      recomputed !== null || (thermalVelocity!.support & bit) !== 0 ? (thermalVelocity!.support & bit) !== 0 : null;
    const cloudFlags = storedCloudFlags && thermalVelocity?.status === 'valid'
      ? {
          cumulus: flag(derived.cumulus, SUPPORT_CUMULUS),
          overdeveloped: flag(derived.overdeveloped, SUPPORT_OVERDEVELOPED),
          cloudCapped: flag(derived.cloudCapped, SUPPORT_CLOUD_CAPPED)
        }
      : {};
    return {
      layers: fields,
      profile: column,
      derived: { ...derived, ...cloudFlags, mixedLayerLclM: cloud.mixedLayerLclM, effectiveCloudLimitM: cloud.effectiveCloudLimitM }
    };
  });
}

async function readDonorFrames(
  bucket: R2Bucket, ctx: WaitContext, signal: AbortSignal, m: ManifestV5,
  surface: NonNullable<ManifestV5['surfaces'][number]>, coverage: ResolvedSparseCoverage,
  frames: Readonly<ManifestV5['frames']>, layers: readonly LayerId[], plan: SamplePlan | null,
  hasFineTerrain: boolean
): Promise<CachedDonorFrame[]> {
  const profiles = surface.profiles!;
  const storedCloudFlags = plan !== null && plan.contributors.length === 1 && usesStoredCloudFlags(m);
  const readLayers = surface.layers.filter(layer => layers.includes(layer) || PROFILE_DERIVED_LAYERS.includes(layer));
  const values = new Map<string, Record<string, unknown>>(), allValues = new Map<string, Record<string, { value: number | null; status: string; support: number }>>(), columns = new Map<string, NativeProfile>(), jobs: ReadJob[] = [];
  for (const frame of frames) {
    values.set(frame.id, Object.fromEntries(layers.map(layer => [layer, { value: null, status: 'outside-domain', support: 0, interpolated: false, surfaceId: surface.id }])));
    allValues.set(frame.id, {});
    columns.set(frame.id, { modelTerrainM: null, surfacePressureHpa: null, status: 'outside-domain', levels: [] });
  }
  if (plan) {
    const requested = frames.map(frame => ({ id: frame.id, index: m.frames.indexOf(frame) }));
    const profileJobs: ReadJob[] = [];
    for (const group of profiles.groups) {
      const shards = group.shards, selected = requested.filter(frame => frame.index >= group.firstFrame && frame.index < group.firstFrame + group.frameCount);
      if (!selected.length) continue;
      const layout = coverage.profileLayouts.get(`${group.frameCount}:${profiles.recordBytes}`);
      if (!layout) fail(503, 'publication-invalid', 'Missing atmospheric profile layout');
      const packed = planShardedPackedSample(layout, plan, selected.map(frame => frame.index - group.firstFrame), shards), shard = shards[packed.shard]!;
      profileJobs.push({ shard, ...packed.byteRange, apply(bytes) {
        for (const frame of selected) {
          try { columns.set(frame.id, readProfileRecord(packedRecordsFromRange(packed, bytes, frame.index - group.firstFrame)[0]!)); }
          catch { fail(503, 'publication-invalid', 'Invalid atmospheric profile record'); }
        }
      } });
    }
    const scalarPlans = sampleChannelGroups(m, surface, coverage, frames, readLayers).map(group => {
      const narrow = planShardedPackedSample(group.layout, plan, group.channels, group.shards);
      const wide = group.layout.channelCount * CELL_BYTES <= 4096
        ? planShardedPackedSample(group.layout, plan, [...new Set([0, ...group.channels, group.layout.channelCount - 1])], group.shards)
        : narrow;
      return { ...group, narrow, wide };
    });
    let totalBytes = profileJobs.reduce((sum, job) => sum + job.length, 0)
      + scalarPlans.reduce((sum, item) => sum + item.narrow.byteRange.length, 0);
    for (const { jobs: samples, shards, narrow, wide } of scalarPlans) {
      const delta = wide.byteRange.length - narrow.byteRange.length;
      const packed = totalBytes + delta <= MAX_SAMPLE_RANGE_BYTES ? (totalBytes += delta, wide) : narrow;
      const shard = shards[packed.shard]!;
      jobs.push({ shard, ...packed.byteRange, apply(bytes) {
        for (const { frameId, layer, channel } of samples) {
          const sample = sampleCells(plan, packedCellsFromRange(packed, bytes, channel), publishedReduction(layer, m.descriptors.layers[layer]));
          const formatted = { ...sample, status: sampleStatusName(sample.status, layer), surfaceId: surface.id };
          allValues.get(frameId)![layer] = formatted;
          if (layers.includes(layer)) values.get(frameId)![layer] = formatted;
        }
      } });
    }
    jobs.push(...profileJobs);
    // The fine terrain lookup uses one slot alongside the donor ranges.
    const reads = MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST - (hasFineTerrain ? 1 : 0);
    await readPackedRanges(bucket, ctx, signal, m.expiresAt, 'profile', jobs, (job, bytes) => job.apply(bytes), MAX_SAMPLE_RANGE_BYTES, reads);
  }
  return buildDonorFrames(frames, values, allValues, columns, storedCloudFlags);
}

export async function serveProfile(
  request: Request,
  bucket: R2Bucket,
  ctx: WaitContext,
  m: ManifestV5,
  entry: StoredModelPointer['retained'][number],
  url: URL
): Promise<Response> {
  const surface = m.surfaces.find(item => item.kind === 'native');
  if (!surface?.profiles) fail(409, 'profile-unavailable', 'This build has no native profiles');
  const profiles = surface.profiles, { lat, lon } = readPointCoordinates(url);
  const { frames, layers } = selectSampleFields(m, url, surface.layers);
  if (layers.some(layer => !surface.layers.includes(layer))) fail(400, 'invalid-query', 'Profile layers must belong to the native surface');
  const estimated = estimateProfileResponseBytes(frames.length, profiles.levelCount, layers.length);
  if (estimated > MAX_POINT_RESPONSE_BYTES) fail(429, 'sample-limit', 'Select fewer profile frames or layers');
  const mapData = optionalMapData(m, entry);
  // A model cell has no use for the bridge from a specific point's fine terrain.
  const modelOnly = url.searchParams.get('terrain') === 'model';
  const terrain = (signal: AbortSignal, concurrency?: number) =>
    modelOnly ? null : readPointFineTerrainM(bucket, m, entry, lat, lon, ctx, signal, concurrency);
  const frameKey = frames.map(frame => frame.id).join(','), layerKey = layers.join(',');
  return cached(canonicalRequest(request, url, { lat: String(lat), lon: String(lon), frame: frameKey, layers: layerKey, ...(modelOnly && { terrain: 'model' }) }), m.expiresAt, ctx, async () => {
    const releases: (() => void)[] = [reserveAllocation(estimated)];
    try {
      const lease = await openPointCoverage(bucket, surface, [{ lat, lon }], ctx, m.descriptors.bounds, request.signal, 'profile', m.tool.pagedCoverage?.[surface.coverage.hash]);
      releases.push(lease.release);
      const { coverage } = lease;
      const geometry = prepareGridGeometry(surface.grid);
      const donor = profileDonor(coverage.mask, lat, lon);
      const point = donor ? geometry.gridToGeographic(donor.column, donor.row) : null;
      const cell = donor && point ? { index: donor.index, lat: point.lat, lon: point.lon, surfaceId: surface.id } : null;

      let donorFrames: readonly CachedDonorFrame[];
      let fineTerrainM: number | null;
      if (cell && donor) {
        const until = Date.parse(m.expiresAt);
        const cache = perBucket(donorProfiles, bucket, () => new ByteCache(PROFILE_CACHE_ENTRIES, ISOLATE_CACHE_BUDGETS.profile));
        const donorKey = `${m.model}:${m.buildId}:${surface.id}:${donor.index}:${PROFILE_DIAGNOSTIC_VERSION}:${frameKey}:${layerKey}`;
        const hitBytes = cache.get(donorKey);
        const hit = hitBytes ? decodeDonorFrames(hitBytes, frames.length) : undefined;
        if (hit) {
          countCacheHit(ctx);
          donorFrames = hit;
          fineTerrainM = await terrain(request.signal);
        } else {
          const failed = new AbortController(), signal = AbortSignal.any([request.signal, failed.signal]);
          const loadDonor = async (): Promise<readonly CachedDonorFrame[]> => {
            const storageKey = ctx.responseCacheEnabled !== false && ctx.cacheOrigin
              ? `profile:${await waitFor(sha256Hex(new TextEncoder().encode(donorKey)), signal)}`
              : undefined;
            if (storageKey) {
              const shared = await matchStorageBytes(storageKey, MAX_POINT_RESPONSE_BYTES, ctx, signal);
              if (shared && shared.until === until) {
                const parsed = decodeDonorFrames(shared.bytes, frames.length);
                if (parsed) {
                  cache.set(donorKey, shared.bytes, shared.bytes.byteLength, until);
                  countCacheHit(ctx);
                  return parsed;
                }
              }
            }
            const loaded = await readDonorFrames(bucket, ctx, signal, m, surface, coverage, frames, layers, donorPlan(donor), !modelOnly && Boolean(mapData));
            const bytes = new TextEncoder().encode(JSON.stringify(loaded));
            cache.set(donorKey, bytes, bytes.byteLength, until);
            if (storageKey && bytes.byteLength <= MAX_POINT_RESPONSE_BYTES) {
              ctx.waitUntil(storeStorageBytes(storageKey, { bytes, until }, ctx));
            }
            return loaded;
          };
          const pending = [loadDonor(), terrain(signal, 1)] as const;
          try {
            [donorFrames, fineTerrainM] = await Promise.all(pending);
          } catch (error) {
            failed.abort(error);
            await Promise.allSettled(pending);
            throw error;
          }
        }
      } else {
        donorFrames = await readDonorFrames(bucket, ctx, request.signal, m, surface, coverage, frames, layers, null, false);
        fineTerrainM = null;
      }

      const result = { version: 1, model: m.model, buildId: m.buildId, cycle: m.cycle, createdAt: m.createdAt, expiresAt: m.expiresAt,
        lat, lon, cell, method: m.method, source: servedSource(m, url.origin), frames: frames.map((frame, index) => {
          const item = donorFrames[index]!;
          const terrainM = item.profile.modelTerrainM;
          const belowGroundBridgeExceeded = fineTerrainM !== null && terrainM !== null
            ? terrainM - fineTerrainM > TERRAIN_COLUMN_PARAMETERS.maximumBelowGroundExtrapolationM
            : undefined;
          return { ...frame, layers: item.layers, profile: item.profile,
            derived: belowGroundBridgeExceeded !== undefined
              ? { ...item.derived, belowGroundBridgeExceeded }
              : item.derived };
        }) };
      const body = JSON.stringify(result), encoded = new TextEncoder().encode(body);
      if (encoded.byteLength > MAX_POINT_RESPONSE_BYTES) fail(429, 'sample-limit', 'Profile response exceeds the byte budget');
      return response(encoded, 'application/json; charset=utf-8', m.expiresAt, await waitFor(sha256Hex(encoded), request.signal));
    } finally { for (const release of releases) release(); }
  }, mapCacheRepresentation(mapData, PROFILE_DIAGNOSTIC_VERSION));
}
