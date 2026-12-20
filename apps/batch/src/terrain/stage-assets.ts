import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { localPath } from '../local-file.js';
import type { TerrainAsset, TerrainStorage } from './contract.js';

/** Keep only temporary paths between chunks. Commit the manifest last after the full set validates. */
export async function validateStoredTerrain<T>(
  { storage, signal, out, ref, manifest }: {
    storage: Pick<TerrainStorage, 'get'>; signal?: AbortSignal; out?: string; ref: TerrainAsset; manifest?: Uint8Array;
  },
  label: string,
  validate: (read: (asset: TerrainAsset) => Promise<Uint8Array>) => Promise<T>
): Promise<T> {
  const pending: Array<{ path: string; temporary: string }> = [];
  try {
    const result = await validate(async asset => {
      signal?.throwIfAborted();
      const bytes = asset.key === ref.key && manifest
        ? manifest : (await storage.get(asset.key, undefined, asset.bytes, signal))?.bytes;
      signal?.throwIfAborted();
      if (!bytes) throw new Error(`${label} asset missing: ${asset.key}`);
      if (out !== undefined) {
        const path = localPath(out, asset.key), temporary = `${path}.${randomUUID()}.tmp`;
        await mkdir(dirname(path), { recursive: true });
        pending.unshift({ path, temporary });
        await writeFile(temporary, bytes, { flag: 'wx', signal });
      }
      return bytes;
    });
    for (const item of pending) {
      signal?.throwIfAborted();
      await rename(item.temporary, item.path);
    }
    return result;
  } finally {
    await Promise.all(pending.map(item => rm(item.temporary, { force: true })));
  }
}
