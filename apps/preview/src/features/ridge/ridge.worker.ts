import { renderRidgeTile, type RidgeWind } from './ridge-render';
import { decodeRidgeTile, type RidgeTile } from './ridge-tile';

/** One map tile: its response tiles (bytes once, then by key), the hour's wind lattice and the Climb ramp. */
export interface RidgeJob {
  readonly id: number; readonly z: number; readonly x: number; readonly y: number;
  readonly tiles: readonly { readonly x: number; readonly y: number; readonly state: 'stored' | 'flat' | 'missing'; readonly bytes?: ArrayBuffer }[];
  readonly wind: RidgeWind; readonly ramp: Uint8Array; readonly rampTopMps: number;
}
export type RidgeReply = { readonly id: number; readonly image?: ImageBitmap; readonly error?: string };

/** Decoded tiles, newest last; 0.6 MB each. */
const decoded = new Map<string, RidgeTile>(), KEEP = 24;

self.onmessage = async ({ data }: MessageEvent<RidgeJob>) => {
  try {
    const tiles = new Map<string, RidgeTile | 'flat' | null>();
    for (const tile of data.tiles) {
      const key = `${tile.x}/${tile.y}`;
      if (tile.state !== 'stored') { tiles.set(key, tile.state === 'flat' ? 'flat' : null); continue; }
      let held = decoded.get(key);
      if (!held && tile.bytes) held = await decodeRidgeTile(new Uint8Array(tile.bytes));
      if (!held) throw new Error(`Ridge tile ${key} was not sent`);
      decoded.delete(key); decoded.set(key, held);
      if (decoded.size > KEEP) decoded.delete(decoded.keys().next().value!);
      tiles.set(key, held);
    }
    const { rgba } = renderRidgeTile(data.z, data.x, data.y, (x, y) => tiles.get(`${x}/${y}`) ?? null, data.wind, data.ramp, data.rampTopMps);
    const image = await createImageBitmap(new ImageData(rgba, 512, 512));
    self.postMessage({ id: data.id, image } satisfies RidgeReply, { transfer: [image] });
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error) } satisfies RidgeReply);
  }
};

/** Keys the worker holds decoded, so the page can skip re-sending bytes. */
