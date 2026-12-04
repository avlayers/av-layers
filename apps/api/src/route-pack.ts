import { STATUS_MASK, STATUS_OUTSIDE, type LayerId, type ManifestV5 } from '@av/contracts';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { encodeRoutePack, routePackBlocks, routePackDays, routePackScale, routePackSurface, ROUTE_LAYERS, ROUTE_PACK_NULL, ROUTE_PACK_SIDE } from '@av/contracts/route-pack';
import { cached, canonicalRequest, edgeRevalidate, fail, gzipOnSend, response } from './http';
import type { WaitContext } from './resources';
import { readSampleValues } from './sample';

/**
 * R2 bytes one pack may read. A pack's cells sit in one stored block per shard and ranges closer than
 * `ROUTE_PACK_GAP_BYTES` join. A day of frames can span two 24-frame shard groups, so a WRF-NZ Alps pack reads
 * 16 × 16 cells × 3,120 B ≈ 0.8 MB from each: 1.6 MB at most.
 */
const MAX_ROUTE_PACK_READ_BYTES = 4 << 20;
/** Joins ranges a few records apart: one WRF-NZ native record is 2,880 B. */
const ROUTE_PACK_GAP_BYTES = 64 << 10;

/**
 * `GET …/route-pack?block=x,y&day=n`: the route layers at the centres of one 16 × 16 block of `routePackSurface`'s cells for
 * the frames of `routePackDays`' day `n`, sampled as `/samples` samples them. Immutable per build.
 */
export async function serveRoutePack(request: Request, bucket: R2Bucket, ctx: WaitContext, m: ManifestV5, url: URL): Promise<Response> {
  const block = /^(0|[1-9][0-9]{0,4}),(0|[1-9][0-9]{0,4})$/.exec(url.searchParams.get('block') ?? ''), chosen = /^(0|[1-9][0-9]{0,3})$/.exec(url.searchParams.get('day') ?? '');
  const grid = routePackSurface(m.surfaces)?.grid;
  if (!grid) fail(404, 'not-found', 'Build has no sample grid');
  const blocks = routePackBlocks(grid), bx = Number(block?.[1]), by = Number(block?.[2]), day = Number(chosen?.[1]), span = routePackDays(m.frames, grid)[day];
  if (!block || !chosen || bx >= blocks[0] || by >= blocks[1] || !span) fail(400, 'invalid-parameter', 'Invalid route pack');
  const layers = ROUTE_LAYERS.filter(layer => m.layers.includes(layer)), frames = m.frames.slice(span[0], span[0] + span[1]);
  const columns = Math.min(ROUTE_PACK_SIDE, grid.width - bx * ROUTE_PACK_SIDE), rows = Math.min(ROUTE_PACK_SIDE, grid.height - by * ROUTE_PACK_SIDE);
  return gzipOnSend(edgeRevalidate(await cached(canonicalRequest(request, url, { block: `${bx},${by}`, day: String(day) }), m.expiresAt, ctx, async () => {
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
    const bytes = encodeRoutePack({ version: 1, buildId: m.buildId, block: [bx, by], columns, rows, frames: frames.map(frame => frame.id), layers, scales, values, flags });
    return response(bytes as Uint8Array<ArrayBuffer>, 'application/octet-stream', m.expiresAt, `route-pack-v3-${m.buildId}-${bx}-${by}-${day}`);
  }, 'route-pack-v3')));
}
