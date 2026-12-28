import { sha256Hex } from '@av/contracts';
import { fail } from './problem';
import { binaryRead, getR2Object, readObjectBytes, StorageUnavailableError, type WaitContext } from './resources';

/** A post-publish file can appear minutes after the build lands. */
export const ABSENT_MS = 60_000;
export interface TileAddress { readonly z: string; readonly x: string; readonly y: string }
interface TileRange { readonly offset: number; readonly bytes: number; readonly sha256: string }

export function validTile({ z, x, y }: TileAddress, zoom: number): boolean {
  return z === String(zoom) && [x, y].every(v => /^(0|[1-9]\d{0,2})$/.test(v) && Number(v) < 2 ** zoom);
}

export function tileRanges(bucket: R2Bucket, kind: 'launches' | 'xc', file: string, ctx: WaitContext, signal: AbortSignal) {
  const range = (offset: number, length: number) => binaryRead(bucket, JSON.stringify([kind, file, offset, length]), async owner => {
    const object = await getR2Object(bucket, file, ctx, { range: { offset, length } });
    if (!object || !('body' in object)) return new Uint8Array(0);
    return readObjectBytes(object, length, 'up-to', ctx, owner);
  }, ctx, signal);

  // A withdrawn, rewritten or damaged file needs a fresh index on the next request.
  async function verified(tile: TileRange, evict: () => void, missing: () => never) {
    const bytes = await range(tile.offset, tile.bytes).catch((error: unknown) => {
      if (error instanceof StorageUnavailableError) evict();
      throw error;
    });
    if (await sha256Hex(bytes) !== tile.sha256) {
      evict();
      if (!bytes.length) return missing();
      return fail(503, 'publication-invalid', kind === 'xc' ? 'XC tile digest mismatch' : 'Launch tile digest mismatch');
    }
    return { bytes: bytes as Uint8Array<ArrayBuffer>, sha256: tile.sha256 };
  }
  return { range, verified };
}
