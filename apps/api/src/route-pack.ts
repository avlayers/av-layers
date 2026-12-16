import { STATUS_MASK, STATUS_OUTSIDE, type LayerId, type ManifestV5 } from '@av/contracts';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { renderedFrames } from '@av/contracts/publication';
import { encodeRoutePack, joinRoutePacks, routePackBlocks, routePackCells, routePackDataBytes, routePackDays, routePackNativeCells, routePackScale, routePackSurface, ROUTE_LAYERS, ROUTE_NATIVE_LAYERS, ROUTE_PACK_NULL, ROUTE_PACK_SIDE, ROUTE_PACKS_MAX, ROUTE_PACKS_MAX_BYTES } from '@av/contracts/route-pack';
import { cached, canonicalRequest, edgeRevalidate, finish, gzipOnSend, response } from './http';
import { fail } from './problem';
import { mapBounded, storageFailure, type WaitContext } from './resources';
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
async function routePack(request: Request, bucket: R2Bucket, ctx: WaitContext, m: ManifestV5, grid: Grid, bx: number, by: number, span: readonly [number, number], version: 1 | 2): Promise<Uint8Array<ArrayBuffer>> {
  const routeLayers = version === 1 ? ROUTE_LAYERS.filter(layer => layer !== 'storm-level') : ROUTE_LAYERS;
  const nativeSurface = version === 2 && routePackSurface(m.surfaces)?.kind === 'fine' ? m.surfaces.find(surface => surface.kind === 'native') : undefined;
  const nativeLayers = nativeSurface ? ROUTE_NATIVE_LAYERS.filter(layer => m.layers.includes(layer)) : [];
  const layers = routeLayers.filter(layer => m.layers.includes(layer) && !nativeLayers.includes(layer as typeof ROUTE_NATIVE_LAYERS[number])), frames = m.frames.slice(span[0], span[0] + span[1]);
  const [columns, rows] = routePackCells(grid, [bx, by]);
  const geometry = prepareGridGeometry(grid), points: { lat: number; lon: number }[] = [], at: number[] = [];
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const point = geometry.gridToGeographic(bx * ROUTE_PACK_SIDE + column, by * ROUTE_PACK_SIDE + row);
    if (point) { at.push(row * columns + column); points.push(point); }
  }
  const cells = nativeSurface && nativeLayers.length ? routePackNativeCells(grid, nativeSurface.grid, [bx, by]) : [];
  const nativeGeometry = nativeSurface && cells.length ? prepareGridGeometry(nativeSurface.grid) : null;
  const nativePoints: { lat: number; lon: number }[] = [], nativeAt: number[] = [];
  cells.forEach((cell, index) => {
    const point = nativeGeometry?.gridToGeographic(cell % nativeSurface!.grid.width, Math.floor(cell / nativeSurface!.grid.width));
    if (point) { nativeAt.push(index); nativePoints.push(point); }
  });
  const count = columns * rows, frameAt = new Map(frames.map((frame, f) => [frame.id, f])), layerAt = new Map<LayerId, number>(layers.map((layer, l) => [layer, l]));
  const nativeLayerAt = new Map<LayerId, number>(nativeLayers.map((layer, l) => [layer, l]));
  const entry = (l: number, f: number, cell: number, stride = count) => (l * frames.length + f) * stride + cell;
  // Cells the grid cannot place read as outside; every other entry must arrive in one shared shard-range pass.
  const raw = new Float32Array(layers.length * frames.length * count).fill(NaN), flags = new Uint8Array(raw.length).fill(STATUS_OUTSIDE), filled = new Uint8Array(raw.length).fill(1);
  for (const cell of at) for (let l = 0; l < layers.length; l++) for (let f = 0; f < frames.length; f++) filled[entry(l, f, cell)] = 0;
  const nativeCount = cells.length, nativeRaw = new Float32Array(nativeLayers.length * frames.length * nativeCount).fill(NaN);
  const nativeFlags = new Uint8Array(nativeRaw.length).fill(STATUS_OUTSIDE), nativeFilled = new Uint8Array(nativeRaw.length).fill(1);
  for (const cell of nativeAt) for (let l = 0; l < nativeLayers.length; l++) for (let f = 0; f < frames.length; f++) nativeFilled[entry(l, f, cell, nativeCount)] = 0;
  if (points.length || nativePoints.length) await readSampleValues(request, bucket, ctx, m, points, frames, layers, {
    maxBytes: MAX_ROUTE_PACK_READ_BYTES, gapBytes: ROUTE_PACK_GAP_BYTES, retainNoLiftValue: true,
    ...(nativePoints.length ? { extra: { points: nativePoints, layers: nativeLayers } } : {}),
    sink: (point, frameId, layer, sample) => {
      const flag = (sample.status & STATUS_MASK) | (sample.support & ~STATUS_MASK), f = frameAt.get(frameId)!;
      if (point < points.length) {
        const index = entry(layerAt.get(layer)!, f, at[point]!);
        raw[index] = sample.value ?? NaN; flags[index] = flag; filled[index] = 1;
      } else {
        const index = entry(nativeLayerAt.get(layer)!, f, nativeAt[point - points.length]!, nativeCount);
        nativeRaw[index] = sample.value ?? NaN; nativeFlags[index] = flag; nativeFilled[index] = 1;
      }
    }
  });
  if (filled.includes(0) || nativeFilled.includes(0)) fail(503, 'publication-invalid', 'Sample surface lacks selected frame or layer');
  const quantize = (source: Float32Array, layerCount: number, stride: number) => {
    const out = new Int16Array(source.length).fill(ROUTE_PACK_NULL);
    const scales = Array.from({ length: layerCount }, (_, l) => stride ? routePackScale(source.subarray(entry(l, 0, 0, stride), entry(l + 1, 0, 0, stride))) : 100);
    if (stride) source.forEach((value, index) => {
      if (Number.isFinite(value)) out[index] = Math.max(-32767, Math.min(32767, Math.round(value * scales[Math.floor(index / (frames.length * stride))]!)));
    });
    return { values: out, scales };
  };
  const { values, scales } = quantize(raw, layers.length, count);
  let native;
  if (nativeSurface && nativeLayers.length) {
    const encoded = quantize(nativeRaw, nativeLayers.length, nativeCount);
    native = { cells, layers: nativeLayers, scales: encoded.scales, values: encoded.values, flags: nativeFlags };
  }
  return encodeRoutePack({ version, native, buildId: m.buildId, block: [bx, by], columns, rows, frames: frames.map(frame => frame.id), layers, scales, values, flags }) as Uint8Array<ArrayBuffer>;
}

/** The pack at block `bx`,`by` of day `day` as `route-pack` answers and caches it, for `request`'s own URL or, with `as`, that one. */
function cachedRoutePack(request: Request, bucket: R2Bucket, ctx: WaitContext, m: ManifestV5, grid: Grid, bx: number, by: number, day: number, span: readonly [number, number], as: Request, version: 1 | 2): Promise<Response> {
  return cached(as, m.expiresAt, ctx, async () =>
    response(await routePack(request, bucket, ctx, m, grid, bx, by, span, version), 'application/octet-stream', m.expiresAt, `route-pack-v5-${version}-${m.buildId}-${bx}-${by}-${day}`), `route-pack-v5-${version}`);
}

/**
 * `GET …/route-pack?block=x,y&day=n`: the route layers at the centres of one 16 × 16 block of `routePackSurface`'s cells for
 * the frames of `routePackDays`' day `n`, sampled as `/samples` samples them. Immutable per build.
 */
export async function serveRoutePack(request: Request, bucket: R2Bucket, ctx: WaitContext, m: ManifestV5, url: URL): Promise<Response> {
  const version = routeVersion(url);
  const block = BLOCK.exec(url.searchParams.get('block') ?? ''), chosen = DAY.exec(url.searchParams.get('day') ?? '');
  const grid = routePackSurface(m.surfaces)?.grid;
  if (!grid) fail(404, 'not-found', 'Build has no sample grid');
  const blocks = routePackBlocks(grid), bx = Number(block?.[1]), by = Number(block?.[2]), day = Number(chosen?.[1]), span = routePackDays(renderedFrames(m), grid)[day];
  if (!block || !chosen || bx >= blocks[0] || by >= blocks[1] || !span) fail(400, 'invalid-parameter', 'Invalid route pack');
  return gzipOnSend(edgeRevalidate(await cachedRoutePack(request, bucket, ctx, m, grid, bx, by, day, span, canonicalRequest(request, url, { block: `${bx},${by}`, day: String(day), ...(version === 2 ? { version: '2' } : {}) }), version)));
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
  const version = routeVersion(url);
  const named = url.searchParams.get('blocks') ?? '', list = named.split(';').map(item => BLOCK.exec(item)), chosen = DAY.exec(url.searchParams.get('day') ?? '');
  const grid = routePackSurface(m.surfaces)?.grid;
  if (!grid) fail(404, 'not-found', 'Build has no sample grid');
  const blocks = routePackBlocks(grid), day = Number(chosen?.[1]), span = routePackDays(renderedFrames(m), grid)[day];
  if (named.length > 256 || list.length > ROUTE_PACKS_MAX || !chosen || !span || list.some(block => !block || Number(block[1]) >= blocks[0] || Number(block[2]) >= blocks[1])) fail(400, 'invalid-parameter', 'Invalid route packs');
  const routeLayers = version === 1 ? ROUTE_LAYERS.filter(layer => layer !== 'storm-level') : ROUTE_LAYERS;
  const wanted = list.map(block => [Number(block![1]), Number(block![2])] as const), layers = routeLayers.filter(layer => m.layers.includes(layer)).length;
  if (new Set(wanted.map(block => block.join())).size !== wanted.length) fail(400, 'invalid-parameter', 'Invalid route packs');
  if (wanted.reduce((sum, block) => { const [columns, rows] = routePackCells(grid, block); const native = version === 2 && routePackSurface(m.surfaces)?.kind === 'fine' ? m.surfaces.find(surface => surface.kind === 'native') : undefined;
    const categorical = native ? ROUTE_NATIVE_LAYERS.filter(layer => m.layers.includes(layer)).length : 0;
    return sum + routePackDataBytes(layers - categorical, span[1], columns * rows) + (native ? routePackDataBytes(categorical, span[1], routePackNativeCells(grid, native.grid, block).length) : 0); }, 0) > ROUTE_PACKS_MAX_BYTES) fail(400, 'invalid-parameter', 'Route packs exceed byte budget');
  const single = new URL(url.origin + url.pathname.replace(/s$/, ''));
  // Each pack as a plain request for it alone, so a conditional request for the group cannot empty one.
  const packs = await mapBounded(wanted, ROUTE_PACKS_AT_ONCE, request.signal, async ([bx, by], reads) => {
    const scoped = new Request(request, { signal: reads }), alone = canonicalRequest(new Request(single, { signal: reads }), single, { block: `${bx},${by}`, day: String(day), ...(version === 2 ? { version: '2' } : {}) });
    const pack = await cachedRoutePack(scoped, bucket, ctx, m, grid, bx, by, day, span, alone, version);
    try { return new Uint8Array(await pack.arrayBuffer()); }
    catch (error) { throw reads.aborted ? reads.reason : storageFailure(error); }
  });
  const canonical = wanted.map(block => block.join()).join(';');
  return gzipOnSend(edgeRevalidate(finish(request, response(joinRoutePacks(packs), 'application/octet-stream', m.expiresAt, `route-packs-v3-${version}-${m.buildId}-${canonical}-${day}`), m.expiresAt)));
}

/** Older clients retain the original pack layout. */
function routeVersion(url: URL): 1 | 2 {
  const version = url.searchParams.get('version');
  if (version !== null && version !== '1' && version !== '2') fail(400, 'invalid-parameter', 'Invalid route pack version');
  return version === '2' ? 2 : 1;
}
