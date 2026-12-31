import { MAX_SAMPLE_RANGE_BYTES, MAX_SAMPLE_POINTS, sampleStatusName, sha256Hex, STATUS_OUTSIDE, STATUS_UNAVAILABLE, surfaceFrameCount, type ForecastSurfaceV5, type LayerId, type ManifestV5 } from '@av/contracts';
import { packedChannelCellsFromRange, planShardedPackedSample, type PackedSamplePlan } from '@av/records/sample-pack';
import { planSample, publishedReduction, sampleCells, type Cell, type Sample } from '@av/contracts/sample-reduction';
import { samplingCovered } from '@av/records/sampler';
import { openPointCoverage } from './coverage';
import { MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST, waitFor, reserveAllocation, estimateJsonBytes, type WaitContext } from './resources';
import { servedSource } from './publication';
import { cached, canonicalRequest, response, taggedJson } from './http';
import { fail } from './problem';
import { readPackedRanges, type PackedRange } from './packed-ranges';
import { readCoordinatePair, readPointCoordinates, sampleChannelGroups, selectSampleFields } from './point-query';

interface Point { lat: number; lon: number }

function admitSampleValues(m: ManifestV5, url: URL, points = 1): void {
  const requested = url.searchParams.get('frame'), frames = requested === 'all' ? m.frames.length : requested === null ? 1 : requested.split(',').length;
  const layers = url.searchParams.get('layers')?.split(',').length ?? m.layers.length;
  if (points * frames * layers > m.descriptors.maxSampleValues) fail(429, 'sample-limit', `Select at most ${m.descriptors.maxSampleValues} point/frame/layer values`);
}

export async function serveSample(request: Request, bucket: R2Bucket, ctx: WaitContext, m: ManifestV5, url: URL): Promise<Response> {
  const { lat, lon } = readPointCoordinates(url);
  admitSampleValues(m, url);
  const { frames, layers: selectedLayers } = selectSampleFields(m, url);
  const canonical = canonicalRequest(request, url, { lat: String(lat), lon: String(lon), frame: frames.map(f => f.id).join(','), layers: selectedLayers.join(',') });
  return cached(canonical, m.expiresAt, ctx, async () => {
    const [result] = await readSamples(canonical, bucket, ctx, m, url.origin, [{ lat, lon }], frames, selectedLayers);
    // Tagged by its body, as /samples and /profile are: a changed answer under the same URL can't revalidate as 304.
    return taggedJson(result, m.expiresAt);
  }, 'sample-v6');
}

export async function serveSamples(request: Request, bucket: R2Bucket, ctx: WaitContext, m: ManifestV5, url: URL): Promise<Response> {
  const raw = url.searchParams.get('points');
  if (!raw) fail(400, 'invalid-query', 'Select coordinate pairs');
  const pairs = raw.split(';');
  if (pairs.length > MAX_SAMPLE_POINTS) fail(429, 'sample-limit', `Select at most ${MAX_SAMPLE_POINTS} points`);
  const points = pairs.map(pair => {
    const values = pair.split(',');
    if (values.length !== 2) fail(400, 'invalid-query', 'Invalid coordinate pair');
    return readCoordinatePair(values[0], values[1]);
  });
  admitSampleValues(m, url, points.length);
  const { frames, layers } = selectSampleFields(m, url);
  return cached(canonicalRequest(request, url, { points: points.map(pointKey).join(';'), frame: frames.map(frame => frame.id).join(','), layers: layers.join(',') }), m.expiresAt, ctx, async () => {
    const unique = [...new Map(points.map(point => [pointKey(point), point])).values()];
    const samples = await readSamples(request, bucket, ctx, m, url.origin, unique, frames, layers);
    const byPoint = new Map(samples.map(sample => [pointKey(sample), sample]));
    const result = { version: 1, model: m.model, buildId: m.buildId, expiresAt: m.expiresAt,
      points: points.map((point, index) => ({ index, sample: byPoint.get(pointKey(point))! })) };
    const release = reserveAllocation(Math.max(1024, estimateJsonBytes(result) * 2));
    try {
      const bytes = new TextEncoder().encode(JSON.stringify(result));
      return response(bytes, 'application/json; charset=utf-8', m.expiresAt, await waitFor(sha256Hex(bytes), request.signal));
    } finally { release(); }
  }, 'samples-v1');
}

const pointKey = ({ lat, lon }: Point) => `${lat},${lon}`;

interface PointPlan {
  point: number; surface: ForecastSurfaceV5; jobs: ReturnType<typeof sampleChannelGroups>[number]['jobs'];
  plan: ReturnType<typeof planSample>; packed: ReturnType<typeof planShardedPackedSample> | null;
  shard: ForecastSurfaceV5['samples']['shards'][number] | undefined;
  cells: Map<number, Cell[]>;
}
type RangeMode = 'span' | 'rows' | 'cells' | 'records';
interface SamplePart { plan: PointPlan; packed: PackedSamplePlan; contributors: number[] }
interface SampleRange extends PackedRange { parts: SamplePart[] }

function sampleParts(plan: PointPlan, mode: RangeMode): SamplePart[] {
  const packed = plan.packed!;
  const all = packed.contributorRanks.map((_, index) => index);
  if (mode === 'span') return [{ plan, packed, contributors: all }];
  const groups: number[][] = [];
  for (const index of all) {
    const previous = groups.at(-1)?.[0];
    if (mode !== 'rows' || previous === undefined || plan.plan!.contributors[previous]!.row !== plan.plan!.contributors[index]!.row) groups.push([]);
    groups.at(-1)!.push(index);
  }
  const channels = mode === 'records' ? packed.channels.map(channel => [channel]) : [packed.channels];
  return groups.flatMap(contributors => channels.map(selected => {
    const ranks = contributors.map(index => packed.contributorRanks[index]!);
    const first = Math.min(...ranks), last = Math.max(...ranks), low = Math.min(...selected), high = Math.max(...selected);
    return { plan, contributors, packed: { ...packed, channels: selected, contributorRanks: ranks,
      byteRange: { offset: (first * packed.channelCount + low) * packed.recordBytes,
        length: ((last - first) * packed.channelCount + high - low + 1) * packed.recordBytes } } };
  }));
}

function sampleRanges(plans: PointPlan[], mode: RangeMode, gapBytes = 0): SampleRange[] {
  const byShard = new Map<string, SamplePart[]>();
  for (const plan of plans) {
    if (!plan.packed || !plan.shard) continue;
    const key = `${plan.shard.key}:${plan.shard.sha256}`, group = byShard.get(key);
    const parts = sampleParts(plan, mode);
    if (group) group.push(...parts); else byShard.set(key, parts);
  }
  const ranges: SampleRange[] = [];
  for (const group of byShard.values()) {
    group.sort((left, right) => left.packed.byteRange.offset - right.packed.byteRange.offset);
    let previous: SampleRange | undefined;
    for (const part of group) {
      const range = part.packed.byteRange;
      if (previous && range.offset <= previous.offset + previous.length + gapBytes) {
        previous.length = Math.max(previous.length, range.offset + range.length - previous.offset);
        previous.parts.push(part);
      } else { previous = { shard: part.plan.shard!, ...range, parts: [part] }; ranges.push(previous); }
    }
  }
  return ranges;
}

async function readSamples(request: Request, bucket: R2Bucket, ctx: WaitContext, m: ManifestV5, origin: string, points: readonly Point[], frames: ManifestV5['frames'], layers: LayerId[]) {
  const values = await readSampleValues(request, bucket, ctx, m, points, frames, layers);
  const source = servedSource(m, origin), surfaces = m.surfaces.map(({ id, kind, layers, coverage }) => ({ id, kind, layers, coverage }));
  return points.map(({ lat, lon }, point) => ({
    version: 5 as const, model: m.model, buildId: m.buildId, lat, lon, method: m.method, source, surfaces, expiresAt: m.expiresAt,
    frames: frames.map(frame => ({ ...frame, layers: Object.fromEntries(layers.map(layer => {
      const value = values[point]!.get(`${frame.id}/${layer}`)!;
      return [layer, { ...value, status: sampleStatusName(value.status, layer) }];
    })) }))
  }));
}

/** Takes one sample of `readSampleValues`; a read sample replaces an unavailable one, and a later surface's read an earlier one's. */
type SampleSink = (point: number, frameId: string, layer: LayerId, sample: Sample, surfaceId: string) => void;

/**
 * Each point's samples keyed `frame/layer`, with raw status codes; every selected frame and layer is present.
 * `read.maxBytes` caps the bytes read from R2, `read.gapBytes` joins ranges this close into one read, and
 * `read.retainNoLiftValue` keeps no-lift samples' own values. With `read.sink`, each sample goes there instead of
 * the maps, and the caller checks that every one arrived.
 * A layer several surfaces publish takes the sample of the last one in the manifest that has the frame.
 */
export async function readSampleValues(
  request: Request, bucket: R2Bucket, ctx: WaitContext, m: ManifestV5, points: readonly Point[], frames: ManifestV5['frames'], layers: readonly LayerId[],
  read: {
    readonly maxBytes: number; readonly gapBytes: number; readonly retainNoLiftValue: boolean; readonly sink?: SampleSink;
    /** Additional points and layers planned into the same shard range pass (`point` offset by `points.length` in `sink`). */
    readonly extra?: { readonly points: readonly Point[]; readonly layers: readonly LayerId[] };
  } = { maxBytes: MAX_SAMPLE_RANGE_BYTES, gapBytes: 0, retainNoLiftValue: false }
): Promise<Map<string, Sample & { surfaceId: string }>[]> {
  const releases: (() => void)[] = [];
  try {
    const plans: PointPlan[] = [];
    const batches = [
      { points, layers, offset: 0 },
      ...(read.extra?.points.length && read.extra.layers.length ? [{ points: read.extra.points, layers: read.extra.layers, offset: points.length }] : [])
    ];
    const values = read.sink ? [] : points.map(() => new Map<string, Sample & { surfaceId: string }>());
    const put = read.sink ?? ((point: number, frameId: string, layer: LayerId, sample: Sample, surfaceId: string) => values[point]!.set(`${frameId}/${layer}`, { ...sample, surfaceId }));
    const pending = [];
    for (const surface of m.surfaces) {
      const surfaceBatches = batches.map(batch => ({ ...batch, selected: batch.layers.filter(layer => surface.layers.includes(layer)) })).filter(batch => batch.points.length > 0 && batch.selected.length > 0);
      if (!surfaceBatches.length) continue;
      const count = surfaceFrameCount(m, surface), available = frames.filter(frame => m.frames.indexOf(frame) < count);
      for (const frame of frames) if (m.frames.indexOf(frame) >= count) for (const batch of surfaceBatches) for (const point of batch.points.keys()) for (const layer of batch.selected) {
        put(batch.offset + point, frame.id, layer, { value: null, status: STATUS_UNAVAILABLE, support: 0, interpolated: false }, surface.id);
      }
      if (!available.length) continue;
      const surfacePoints = surfaceBatches.length === 1 ? surfaceBatches[0]!.points : surfaceBatches.flatMap(batch => batch.points);
      pending.push((async () => {
        const lease = await openPointCoverage(bucket, surface, surfacePoints, ctx, m.descriptors.bounds, request.signal, 'sample', m.tool.pagedCoverage?.[surface.coverage.hash]);
        releases.push(lease.release);
        return { surface, surfaceBatches, available, coverage: lease.coverage };
      })());
    }
    const loaded = [];
    for (const result of await Promise.allSettled(pending)) {
      if (result.status === 'rejected') throw result.reason;
      loaded.push(result.value);
    }
    request.signal.throwIfAborted();
    for (const { surface, surfaceBatches, available, coverage } of loaded) for (const batch of surfaceBatches) {
      const groups = sampleChannelGroups(m, surface, coverage, available, batch.selected);
      for (const [point, { lat, lon }] of batch.points.entries()) {
        const covered = samplingCovered(coverage.mask, lat, lon), plan = covered ? planSample(surface.grid, lat, lon) : null;
        if (covered && !plan) fail(503, 'publication-invalid', 'Surface coverage lacks sample support');
        for (const { jobs, layout, channels, shards } of groups) {
          let packed: ReturnType<typeof planShardedPackedSample> | null = null;
          try { if (plan) packed = planShardedPackedSample(layout, plan, channels, shards); }
          catch { fail(503, 'publication-invalid', 'Invalid sample layout'); }
          const shard = packed ? shards[packed.shard] : undefined;
          if (packed && !shard) fail(503, 'publication-invalid', 'Invalid sample range');
          plans.push({ point: batch.offset + point, surface, jobs, plan, packed, shard, cells: new Map() });
        }
      }
    }
    const rangeBytes = (ranges: SampleRange[]) => ranges.reduce((total, range) => total + range.length, 0);
    const { maxBytes } = read;
    let ranges = sampleRanges(plans, 'span', read.gapBytes);
    // Keep one-wave reads narrow; scattered queries split further to retain the byte budget.
    if (ranges.length <= MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST || rangeBytes(ranges) > maxBytes) {
      const rows = sampleRanges(plans, 'rows');
      if (rows.length === ranges.length || rangeBytes(ranges) > maxBytes
          || rows.length <= MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST && rangeBytes(ranges) - rangeBytes(rows) >= 4096) ranges = rows;
    }
    if (rangeBytes(ranges) > maxBytes) {
      // Spanning selected channels within a cell saves a read for each gap it bridges.
      ranges = sampleRanges(plans, 'cells');
      if (rangeBytes(ranges) > maxBytes) ranges = sampleRanges(plans, 'records');
    }
    await readPackedRanges(bucket, ctx, request.signal, m.expiresAt, 'sample', ranges, (range, bytes) => {
      for (const part of range.parts) {
        const selected = part.packed.byteRange, offset = selected.offset - range.offset;
        const contents = bytes.subarray(offset, offset + selected.length);
        const decoded = packedChannelCellsFromRange(part.packed, contents), count = part.plan.plan!.contributors.length;
        for (let at = 0; at < decoded.length; at++) {
          const channel = part.packed.channels[at]!;
          // A part holding every contributor is the sample's cells as decoded.
          if (part.contributors.length === count) { part.plan.cells.set(channel, decoded[at]!); continue; }
          let cells = part.plan.cells.get(channel);
          if (!cells) { cells = new Array(count); part.plan.cells.set(channel, cells); }
          for (const [index, contributor] of part.contributors.entries()) cells[contributor] = decoded[at]![index]!;
        }
      }
    }, maxBytes);
    for (const { point, surface, jobs, plan, packed, cells } of plans) for (const job of jobs) {
      const contributors = cells.get(job.channel);
      if (packed && (!contributors || contributors.includes(undefined as never))) fail(503, 'publication-invalid', 'Sample range lacks a contributor');
      const value = plan && contributors ? sampleCells(plan, contributors, publishedReduction(job.layer, m.descriptors.layers[job.layer]), read.retainNoLiftValue)
        : { value: null, status: STATUS_OUTSIDE, support: 0, interpolated: false };
      put(point, job.frameId, job.layer, value, surface.id);
    }
    for (const point of values) for (const frame of frames) for (const layer of layers) {
      if (!point.has(`${frame.id}/${layer}`)) fail(503, 'publication-invalid', 'Sample surface lacks selected frame or layer');
    }
    return values;
  } finally { for (const release of releases) release(); }
}
