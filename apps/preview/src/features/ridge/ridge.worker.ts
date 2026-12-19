import { renderRidgeTile, type RidgeWind } from './ridge-render';
import { decodeRidgeTile, RIDGE_ZOOM, type RidgeTile } from './ridge-tile';

/**
 * One map tile: the response tiles it and its upwind margin cover, with their manifest state; `base` is the build's
 * tile URL prefix (`…/v1/terrain/ridge/<build>/10`). The worker fetches and decodes stored tiles itself.
 */
export interface RidgeJob {
  readonly id: number; readonly z: number; readonly x: number; readonly y: number; readonly base: string;
  readonly tiles: readonly { readonly x: number; readonly y: number; readonly state: 'stored' | 'flat' | 'missing' }[];
  readonly wind: RidgeWind; readonly ramp: Uint8Array; readonly rampTopMps: number;
}
export type RidgeReply = { readonly id: number; readonly image?: ImageBitmap; readonly error?: string };

/** Decoded tiles, newest last; 0.6 MB each. A failed fetch is not kept, so the next job retries it. */
const decoded = new Map<string, Promise<RidgeTile | 'unknown'>>(), KEEP = 32, MAX_TILE_BYTES = 1 << 20, N10 = 2 ** RIDGE_ZOOM;

const load = (base: string, x: number, y: number): Promise<RidgeTile | 'unknown'> => {
  const key = `${base}/${(x + N10) % N10}/${y}`;
  let held = decoded.get(key);
  if (held) decoded.delete(key);
  else held = fetch(key).then(async response => {
    const body = response.ok ? await response.arrayBuffer() : null;
    if (!body || body.byteLength > MAX_TILE_BYTES) throw new Error(`Ridge tile ${response.status}`);
    return decodeRidgeTile(new Uint8Array(body));
  }).catch(() => { decoded.delete(key); return 'unknown' as const; });
  decoded.set(key, held);
  if (decoded.size > KEEP) decoded.delete(decoded.keys().next().value!);
  return held;
};

self.onmessage = async ({ data }: MessageEvent<RidgeJob>) => {
  try {
    const tiles = new Map(await Promise.all(data.tiles.map(async tile =>
      [`${tile.x}/${tile.y}`, tile.state === 'stored' ? await load(data.base, tile.x, tile.y) : tile.state === 'flat' ? 'flat' as const : null] as const)));
    const rgba = renderRidgeTile(data.z, data.x, data.y, (x, y) => tiles.get(`${x}/${y}`) ?? null, data.wind, data.ramp, data.rampTopMps);
    const image = await createImageBitmap(new ImageData(rgba, 512, 512));
    self.postMessage({ id: data.id, image } satisfies RidgeReply, { transfer: [image] });
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error) } satisfies RidgeReply);
  }
};
