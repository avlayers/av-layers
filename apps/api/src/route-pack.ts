import type { ManifestV5 } from '@av/contracts';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { encodeRoutePack, MAX_ROUTE_PACK_BYTES, routePackLattice, routePackScale, ROUTE_LAYERS, ROUTE_PACK_FRAMES, ROUTE_PACK_NULL, ROUTE_PACK_SIDE } from '@av/contracts/route-pack';
import { cached, fail, gzipOnSend, response } from './http';
import type { WaitContext } from './resources';
import { readSampleValues } from './sample';

/**
 * `GET …/route-pack?block=x,y&frames=n`: the route layers at one block of the native grid's route lattice for
 * frames `n * ROUTE_PACK_FRAMES` onward, sampled as `/samples` samples them. Immutable per build.
 */
export async function serveRoutePack(request: Request, bucket: R2Bucket, ctx: WaitContext, m: ManifestV5, url: URL): Promise<Response> {
  const block = /^(0|[1-9][0-9]{0,4}),(0|[1-9][0-9]{0,4})$/.exec(url.searchParams.get('block') ?? ''), chunk = /^(0|[1-9][0-9]{0,3})$/.exec(url.searchParams.get('frames') ?? '');
  const native = m.surfaces.find(surface => surface.kind === 'native');
  if (!native) fail(404, 'not-found', 'Build has no native grid');
  const lattice = routePackLattice(native.grid), bx = Number(block?.[1]), by = Number(block?.[2]), first = Number(chunk?.[1]) * ROUTE_PACK_FRAMES;
  if (!block || !chunk || bx >= lattice.blocks[0] || by >= lattice.blocks[1] || first >= m.frames.length) fail(400, 'invalid-parameter', 'Invalid route pack');
  const layers = ROUTE_LAYERS.filter(layer => m.layers.includes(layer)), frames = m.frames.slice(first, first + ROUTE_PACK_FRAMES);
  const columns = Math.min(ROUTE_PACK_SIDE, lattice.columns - bx * ROUTE_PACK_SIDE), rows = Math.min(ROUTE_PACK_SIDE, lattice.rows - by * ROUTE_PACK_SIDE);
  const result = await cached(request, m.expiresAt, ctx, async () => {
    const geometry = prepareGridGeometry(native.grid), points: { lat: number; lon: number }[] = [], at: number[] = [];
    for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
      const point = geometry.gridToGeographic(Math.min(native.grid.width - 1, (bx * ROUTE_PACK_SIDE + column) * lattice.stride), Math.min(native.grid.height - 1, (by * ROUTE_PACK_SIDE + row) * lattice.stride));
      if (point) { at.push(row * columns + column); points.push(point); }
    }
    const read = points.length ? await readSampleValues(request, bucket, ctx, m, points, frames, [...layers]) : [];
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
    if (bytes.byteLength > MAX_ROUTE_PACK_BYTES) fail(503, 'publication-invalid', 'Route pack exceeds its byte budget');
    return response(bytes as Uint8Array<ArrayBuffer>, 'application/octet-stream', m.expiresAt, `route-pack-${m.buildId}-${bx}-${by}-${first}`);
  }, 'route-pack-v1');
  result.headers.set('cloudflare-cdn-cache-control', result.headers.get('cache-control')!.replace(', immutable', ', must-revalidate'));
  return gzipOnSend(result);
}
