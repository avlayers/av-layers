import { createHash } from 'node:crypto';

interface ArchiveListedObject {
  readonly key: string;
  readonly size?: number;
  readonly lastModified?: Date;
}

/** Read-only view of the live serving bucket. */
export interface ArchiveReadStore {
  get(key: string, range?: { offset: number; length: number }, maxBytes?: number, signal?: AbortSignal): Promise<{ bytes: Uint8Array; etag: string } | null>;
  head(key: string, signal?: AbortSignal): Promise<{ size: number; etag: string; metadata?: Record<string, string> } | null>;
  list(prefix: string, signal?: AbortSignal): Promise<ArchiveListedObject[]>;
}

/** Append-only view of the archive bucket (no `delete` method). */
export interface ArchiveWriteStore extends ArchiveReadStore {
  put(key: string, bytes: Uint8Array, condition: { ifNoneMatch: '*'; signal?: AbortSignal }, contentType?: string, metadata?: Record<string, string>): Promise<void>;
}

export const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function isPreconditionConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const value = error as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  return value.$metadata?.httpStatusCode === 412 || value.name === 'PreconditionFailed' || value.Code === 'PreconditionFailed';
}

/** Write once under `If-None-Match: "*"`; returns `false` when an identical object already exists. */
export async function putImmutableVerified(
  store: ArchiveWriteStore,
  key: string,
  bytes: Uint8Array,
  contentType: string,
  signal?: AbortSignal,
  extraMetadata?: Record<string, string>
): Promise<{ written: boolean; sha256: string; bytes: number }> {
  const digest = sha256Hex(bytes);
  try {
    await store.put(key, bytes, { ifNoneMatch: '*', signal }, contentType, { ...extraMetadata, sha256: digest });
    return { written: true, sha256: digest, bytes: bytes.byteLength };
  } catch (error) {
    if (!isPreconditionConflict(error)) throw error;
    const existing = await store.get(key, undefined, bytes.byteLength + 1, signal);
    if (!existing || existing.bytes.byteLength !== bytes.byteLength || sha256Hex(existing.bytes) !== digest) {
      throw new Error(`Immutable archive conflict with different payload: ${key}`, { cause: error });
    }
    return { written: false, sha256: digest, bytes: bytes.byteLength };
  }
}

interface MemoryArchiveStore extends ArchiveWriteStore {
  readonly raw: Map<string, { bytes: Uint8Array; etag: string; metadata?: Record<string, string> }>;
}

/** In-memory append-only archive store for benchmarks and clean-room verification. */
export function createMemoryArchiveStore(): MemoryArchiveStore {
  const raw = new Map<string, { bytes: Uint8Array; etag: string; metadata?: Record<string, string> }>();
  return {
    raw,
    async get(key, range, maxBytes) {
      const entry = raw.get(key);
      if (!entry) return null;
      const bytes = range ? entry.bytes.subarray(range.offset, range.offset + range.length) : entry.bytes;
      if (maxBytes !== undefined && bytes.byteLength > maxBytes) {
        throw new Error(`Object exceeds maxBytes (${bytes.byteLength} > ${maxBytes}): ${key}`);
      }
      return { bytes: new Uint8Array(bytes), etag: entry.etag };
    },
    async head(key) {
      const entry = raw.get(key);
      if (!entry) return null;
      return { size: entry.bytes.byteLength, etag: entry.etag, metadata: entry.metadata };
    },
    async list(prefix) {
      return [...raw.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([key, v]) => ({ key, size: v.bytes.byteLength }))
        .sort((a, b) => a.key.localeCompare(b.key));
    },
    async put(key, bytes, condition, _contentType, metadata) {
      if (condition.ifNoneMatch === '*' && raw.has(key)) {
        const err = new Error(`PreconditionFailed: ${key}`) as Error & { name: string };
        err.name = 'PreconditionFailed';
        throw err;
      }
      const copy = new Uint8Array(bytes);
      raw.set(key, { bytes: copy, etag: sha256Hex(copy), metadata });
    }
  };
}
