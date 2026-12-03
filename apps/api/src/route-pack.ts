import type { ManifestV5 } from '@av/contracts';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { encodeRoutePack, routePackBlocks, routePackScale, routePackSurface, ROUTE_LAYERS, ROUTE_PACK_FRAMES, ROUTE_PACK_NULL, ROUTE_PACK_SIDE } from '@av/contracts/route-pack';
import { cached, fail, gzipOnSend, response } from './http';
import type { WaitContext } from './resources';
import { readSampleValues } from './sample';

/**
 * R2 bytes one pack may read. A pack's cells sit in one stored block per shard, and ranges closer than
 * `ROUTE_PACK_GAP_BYTES` join, so a 24-frame WRF-NZ Alps pack makes one read per shard of 17 × 17 cells × 3,120 B
 * ≈ 0.9 MB.
 */
const MAX_ROUTE_PACK_READ_BYTES = 4 << 20;
/** Joins the rows of a block across its seam cell: one WRF-NZ native record is 2,880 B. */
const ROUTE_PACK_GAP_BYTES = 64 << 10;

/**
 * `GET …/route-pack?block=x,y&frames=n`: the route layers at the centres of one 16 × 16 block of `routePackSurface`'s cells for
 * frames `n * ROUTE_PACK_FRAMES` onward, sampled as `/samples` samples them. Immutable per build.
 */
export async function serveRoutePack(request: Request, bucket: R2Bucket, ctx: WaitContext, m: ManifestV5, url: URL): Promise<Response> {
  const block = /^(0|[1-9][0-9]{0,4}),(0|[1-9][0-9]{0,4})$/.exec(url.searchParams.get('block') ?? ''), chunk = /^(0|[1-9][0-9]{0,3})$/.exec(url.searchParams.get('frames') ?? '');
  const grid = routePackSurface(m.surfaces)?.grid;
  if (!grid) fail(404, 'not-found', 'Build has no sample grid');
  const blocks = routePackBlocks(grid), bx = Number(block?.[1]), by = Number(block?.[2]), first = Number(chunk?.[1]) * ROUTE_PACK_FRAMES;
  if (!block || !chunk || bx >= blocks[0] || by >= blocks[1] || first >= m.frames.length) fail(400, 'invalid-parameter', 'Invalid route pack');
  const layers = ROUTE_LAYERS.filter(layer => m.layers.includes(layer)), frames = m.frames.slice(first, first + ROUTE_PACK_FRAMES);
  const columns = Math.min(ROUTE_PACK_SIDE, grid.width - bx * ROUTE_PACK_SIDE), rows = Math.min(ROUTE_PACK_SIDE, grid.height - by * ROUTE_PACK_SIDE);
  const result = await cached(request, m.expiresAt, ctx, async () => {
    const geometry = prepareGridGeometry(grid), points: { lat: number; lon: number }[] = [], at: number[] = [];
    for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
      const point = geometry.gridToGeographic(bx * ROUTE_PACK_SIDE + column, by * ROUTE_PACK_SIDE + row);
      if (point) { at.push(row * columns + column); points.push(point); }
    }
    const read = points.length ? await readSampleValues(request, bucket, ctx, m, points, frames, [...layers], { maxBytes: MAX_ROUTE_PACK_READ_BYTES, gapBytes: ROUTE_PACK_GAP_BYTES, retainNoLiftValue: true }) : [];
    const count = columns * rows, values = new Int16Array(layers.length * frames.length * count).fill(ROUTE_PACK_NULL);
    // Points the grid cannot place read as outside.
    const flags = new Uint8Array(values.length).fill(3), scales: number[] = [];
    layers.forEach((layer, l) => {
      const scale = routePackScale(read.flatMap(point => frames.map(frame => point.get(`${frame.id}/${layer}`)?.value ?? NaN)));
      scales.push(scale);
      frames.forEach((frame, f) => read.forEach((point, i) => {
        const sample = point.get(`${frame.id}/${layer}`)!, index = (l * frames.length + f) * count + at[i]!;
        if (sample.value !== null && Number.isFinite(sample.value)) values[index] = Math.max(-32767, Math.min(32767, Math.round(sample.value * scale)));
        flags[index] = (sample.status & 3) | (sample.support & ~3);
      }));
    });
    const bytes = encodeRoutePack({ version: 1, buildId: m.buildId, block: [bx, by], columns, rows, frames: frames.map(frame => frame.id), layers, scales, values, flags });
    return response(bytes as Uint8Array<ArrayBuffer>, 'application/octet-stream', m.expiresAt, `route-pack-${m.buildId}-${bx}-${by}-${first}`);
  }, 'route-pack-v2');
  result.headers.set('cloudflare-cdn-cache-control', result.headers.get('cache-control')!.replace(', immutable', ', must-revalidate'));
  return gzipOnSend(result);
}
