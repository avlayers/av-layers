import { STATUS_MASK, STATUS_OUTSIDE, type LayerId, type ManifestV5 } from '@av/contracts';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { encodeRoutePack, joinRoutePacks, routePackBlocks, routePackCells, routePackDataBytes, routePackDays, routePackScale, routePackSurface, ROUTE_LAYERS, ROUTE_PACK_NULL, ROUTE_PACK_SIDE, ROUTE_PACKS_MAX, ROUTE_PACKS_MAX_BYTES } from '@av/contracts/route-pack';
import { cached, canonicalRequest, edgeRevalidate, fail, finish, gzipOnSend, response } from './http';
import { mapBounded, StorageUnavailableError, type WaitContext } from './resources';
import { readSampleValues } from './sample';

/**
 * R2 bytes one pack may read. A pack's cells sit in one stored block per shard and ranges closer than
 * `ROUTE_PACK_GAP_BYTES` join. A day of frames can span two 24-frame shard groups, so a WRF-NZ Alps pack reads
 * 16 × 16 cells × 3,120 B ≈ 0.8 MB from each: 1.6 MB at most.
 */
const MAX_ROUTE_PACK_READ_BYTES = 4 << 20;
/** Joins ranges a few records apart: one WRF-NZ native record is 2,880 B. */
const ROUTE_PACK_GAP_BYTES = 64 << 10;

type Grid = NonNullable<ReturnType<typeof routePackSurface<ManifestV5['surfaces'][number]>>>['grid'];
const BLOCK = /^(0|[1-9][0-9]{0,4}),(0|[1-9][0-9]{0,4})$/, DAY = /^(0|[1-9][0-9]{0,3})$/;

/** The bytes of the pack at block `bx`,`by` for the frames `span` of `m`. */
async function routePack(request: Request, bucket: R2Bucket, ctx: WaitContext, m: ManifestV5, grid: Grid, bx: number, by: number, span: readonly [number, number]): Promise<Uint8Array<ArrayBuffer>> {
  const layers = ROUTE_LAYERS.filter(layer => m.layers.includes(layer)), frames = m.frames.slice(span[0], span[0] + span[1]);
  const [columns, rows] = routePackCells(grid, [bx, by]);
  const geometry = prepareGridGeometry(grid), points: { lat: number; lon: number }[] = [], at: number[] = [];
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const point = geometry.gridToGeographic(bx * ROUTE_PACK_SIDE + column, by * ROUTE_PACK_SIDE + row);
    if (point) { at.push(row * columns + column); points.push(point); }
  }
  const count = columns * rows, frameAt = new Map(frames.map((frame, f) => [frame.id, f])), layerAt = new Map<LayerId, number>(layers.map((layer, l) => [layer, l]));
  const entry = (l: number, f: number, cell: number) => (l * frames.length + f) * count + cell;
  // Cells the grid cannot place read as outside; every other entry must arrive.
  const raw = new Float32Array(layers.length * frames.length * count).fill(NaN), flags = new Uint8Array(raw.length).fill(STATUS_OUTSIDE), filled = new Uint8Array(raw.length).fill(1);
  for (const cell of at) for (let l = 0; l < layers.length; l++) for (let f = 0; f < frames.length; f++) filled[entry(l, f, cell)] = 0;
  if (points.length) await readSampleValues(request, bucket, ctx, m, points, frames, [...layers], {
    maxBytes: MAX_ROUTE_PACK_READ_BYTES, gapBytes: ROUTE_PACK_GAP_BYTES, retainNoLiftValue: true,
    sink: (point, frameId, layer, sample) => {
      const index = entry(layerAt.get(layer)!, frameAt.get(frameId)!, at[point]!);
      raw[index] = sample.value ?? NaN; flags[index] = (sample.status & STATUS_MASK) | (sample.support & ~STATUS_MASK); filled[index] = 1;
    }
  });
  if (filled.includes(0)) fail(503, 'publication-invalid', 'Sample surface lacks selected frame or layer');
  const values = new Int16Array(raw.length).fill(ROUTE_PACK_NULL), scales = layers.map((_, l) => routePackScale(raw.subarray(entry(l, 0, 0), entry(l + 1, 0, 0))));
  raw.forEach((value, index) => {
    if (Number.isFinite(value)) values[index] = Math.max(-32767, Math.min(32767, Math.round(value * scales[Math.floor(index / (frames.length * count))]!)));
  });
  return encodeRoutePack({ version: 1, buildId: m.buildId, block: [bx, by], columns, rows, frames: frames.map(frame => frame.id), layers, scales, values, flags }) as Uint8Array<ArrayBuffer>;
}

/** The pack at block `bx`,`by` of day `day` as `route-pack` answers and caches it, for `request`'s own URL or, with `as`, that one. */
function cachedRoutePack(request: Request, bucket: R2Bucket, ctx: WaitContext, m: ManifestV5, grid: Grid, bx: number, by: number, day: number, span: readonly [number, number], as: Request): Promise<Response> {
  return cached(as, m.expiresAt, ctx, async () =>
    response(await routePack(request, bucket, ctx, m, grid, bx, by, span), 'application/octet-stream', m.expiresAt, `route-pack-v3-${m.buildId}-${bx}-${by}-${day}`), 'route-pack-v3');
}

/**
 * `GET …/route-pack?block=x,y&day=n`: the route layers at the centres of one 16 × 16 block of `routePackSurface`'s cells for
 * the frames of `routePackDays`' day `n`, sampled as `/samples` samples them. Immutable per build.
 */
export async function serveRoutePack(request: Request, bucket: R2Bucket, ctx: WaitContext, m: ManifestV5, url: URL): Promise<Response> {
  const block = BLOCK.exec(url.searchParams.get('block') ?? ''), chosen = DAY.exec(url.searchParams.get('day') ?? '');
  const grid = routePackSurface(m.surfaces)?.grid;
  if (!grid) fail(404, 'not-found', 'Build has no sample grid');
  const blocks = routePackBlocks(grid), bx = Number(block?.[1]), by = Number(block?.[2]), day = Number(chosen?.[1]), span = routePackDays(m.frames, grid)[day];
  if (!block || !chosen || bx >= blocks[0] || by >= blocks[1] || !span) fail(400, 'invalid-parameter', 'Invalid route pack');
  return gzipOnSend(edgeRevalidate(await cachedRoutePack(request, bucket, ctx, m, grid, bx, by, day, span, canonicalRequest(request, url, { block: `${bx},${by}`, day: String(day) }))));
}

/** Packs of one `route-packs` request built at once: as two `route-pack` requests would be. */
const ROUTE_PACKS_AT_ONCE = 2;

/**
 * `GET …/route-packs?blocks=x,y;x,y&day=n`: the packs `route-pack` answers for each block, joined as `joinRoutePacks` joins
 * them, in the order asked: at most `ROUTE_PACKS_MAX` different blocks of at most `ROUTE_PACKS_MAX_BYTES` together. Each
 * is read from, and kept in, the response cache `route-pack` uses, so the two routes share what either built. A download
 * waits for one answer where it waited for several. Immutable per build.
 */
export async function serveRoutePacks(request: Request, bucket: R2Bucket, ctx: WaitContext, m: ManifestV5, url: URL): Promise<Response> {
  const named = url.searchParams.get('blocks') ?? '', list = named.split(';').map(item => BLOCK.exec(item)), chosen = DAY.exec(url.searchParams.get('day') ?? '');
  const grid = routePackSurface(m.surfaces)?.grid;
  if (!grid) fail(404, 'not-found', 'Build has no sample grid');
  const blocks = routePackBlocks(grid), day = Number(chosen?.[1]), span = routePackDays(m.frames, grid)[day];
  if (named.length > 256 || list.length > ROUTE_PACKS_MAX || !chosen || !span || list.some(block => !block || Number(block[1]) >= blocks[0] || Number(block[2]) >= blocks[1])) fail(400, 'invalid-parameter', 'Invalid route packs');
  const wanted = list.map(block => [Number(block![1]), Number(block![2])] as const), layers = ROUTE_LAYERS.filter(layer => m.layers.includes(layer)).length;
  if (new Set(wanted.map(block => block.join())).size !== wanted.length) fail(400, 'invalid-parameter', 'Invalid route packs');
  if (wanted.reduce((sum, block) => { const [columns, rows] = routePackCells(grid, block); return sum + routePackDataBytes(layers, span[1], columns * rows); }, 0) > ROUTE_PACKS_MAX_BYTES) fail(400, 'invalid-parameter', 'Route packs exceed byte budget');
  const single = new URL(url.origin + url.pathname.replace(/s$/, ''));
  // Each pack as a plain request for it alone, so a conditional request for the group cannot empty one.
  const packs = await mapBounded(wanted, ROUTE_PACKS_AT_ONCE, request.signal, async ([bx, by], reads) => {
    const scoped = new Request(request, { signal: reads }), alone = canonicalRequest(new Request(single, { signal: reads }), single, { block: `${bx},${by}`, day: String(day) });
    const pack = await cachedRoutePack(scoped, bucket, ctx, m, grid, bx, by, day, span, alone);
    try { return new Uint8Array(await pack.arrayBuffer()); }
    catch (error) { throw reads.aborted ? reads.reason : new StorageUnavailableError('Route pack body failed', { cause: error }); }
  });
  const canonical = wanted.map(block => block.join()).join(';');
  return gzipOnSend(edgeRevalidate(finish(request, response(joinRoutePacks(packs), 'application/octet-stream', m.expiresAt, `route-packs-v1-${m.buildId}-${canonical}-${day}`), m.expiresAt)));
}
