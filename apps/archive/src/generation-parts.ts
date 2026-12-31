import { sha256Hex, type ArchiveReadStore } from './storage.js';

type Kind = 'points' | 'profiles';
interface Part { readonly key: string; readonly bytes: number; readonly sha256: string }

export function generationPartKey(prefix: string, kind: Kind, index = 0): string {
  return `${prefix}/${kind}${index ? `-part-${String(index).padStart(4, '0')}` : ''}.json.zst`;
}

/** Keep at most one compressed part and its decoded payload live until the consumer finishes. */
export async function readGenerationParts(
  store: ArchiveReadStore,
  generation: { prefix: string; kind: Kind; parts: readonly Part[]; maxBytes: number; rowCount?: number },
  consume: (bytes: Uint8Array, index: number) => Promise<number>, signal?: AbortSignal
): Promise<void> {
  const { prefix, kind, parts, maxBytes, rowCount } = generation;
  const name = kind === 'points' ? 'Point' : 'Profile';
  let rows = 0;
  for (const [index, part] of parts.entries()) {
    signal?.throwIfAborted();
    if (part.key !== generationPartKey(prefix, kind, index)) throw new Error(`${name} generation part key outside prefix: ${part.key}`);
    if (part.bytes > maxBytes) throw new Error(`${name} generation part exceeds size budget: ${part.bytes}`);
    const obj = await store.get(part.key, undefined, part.bytes, signal);
    if (!obj || obj.bytes.byteLength !== part.bytes || sha256Hex(obj.bytes) !== part.sha256) {
      throw new Error(`${name}s missing or corrupt: ${part.key}`);
    }
    rows += await consume(obj.bytes, index);
  }
  if ((kind === 'points' || rowCount !== undefined) && rows !== rowCount) {
    throw new Error(`${name} generation rowCount mismatch: expected ${rowCount}, got ${rows}`);
  }
}
