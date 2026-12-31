import { createHash } from 'node:crypto';
import pMap from 'p-map';

interface ArchiveListedObject {
  readonly key: string;
  readonly size?: number;
  readonly lastModified?: Date;
}

interface ListWindow {
  readonly startAfter?: string;
  readonly limit?: number;
  readonly delimiter?: '-' | '/';
}

/** Read-only view of the live serving bucket. */
export interface ArchiveReadStore {
  get(key: string, range?: { offset: number; length: number }, maxBytes?: number, signal?: AbortSignal): Promise<{ bytes: Uint8Array; etag: string } | null>;
  head(key: string, signal?: AbortSignal): Promise<{ size: number; etag: string; metadata?: Record<string, string> } | null>;
  list(prefix: string, signal?: AbortSignal, window?: ListWindow): Promise<ArchiveListedObject[]>;
}

/** Append-only view of the archive bucket (no `delete` method). */
export interface ArchiveWriteStore extends ArchiveReadStore {
  put(key: string, bytes: Uint8Array, condition: { ifNoneMatch: '*'; signal?: AbortSignal }, contentType?: string, metadata?: Record<string, string>): Promise<void>;
}

export const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export function isValidUtcDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

/** An S3/R2 conditional write refused because the object exists (HTTP 412). */
export function isPreconditionConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const value = error as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  return value.$metadata?.httpStatusCode === 412 || value.name === 'PreconditionFailed' || value.Code === 'PreconditionFailed';
}

const HEAD_CONCURRENCY = 8;

/** Require all siblings before committing the manifest. R2 reports -1 for an omitted length. */
export async function verifyArchiveSiblings(
  store: Pick<ArchiveReadStore, 'head'>, targets: readonly (string | { key: string; bytes: number })[], signal?: AbortSignal
): Promise<void> {
  await pMap(targets, async target => {
    const key = typeof target === 'string' ? target : target.key;
    const head = await store.head(key, signal);
    if (!head) throw new Error(`Archive sibling missing prior to manifest commit: ${key}`);
    if (typeof target !== 'string' && head.size !== -1 && head.size !== target.bytes) {
      throw new Error(`Archive sibling size mismatch prior to manifest commit: ${key}`);
    }
  }, { concurrency: HEAD_CONCURRENCY, signal });
}

/** Write once under `If-None-Match: "*"`; returns `false` when an identical (or semantically equivalent) object already exists. */
export async function putImmutableVerified(
  store: ArchiveWriteStore,
  key: string,
  bytes: Uint8Array,
  contentType: string,
  signal?: AbortSignal,
  extraMetadata?: Record<string, string>,
  equivalentExisting?: (existingBytes: Uint8Array) => boolean
): Promise<{ written: boolean; sha256: string; bytes: number; existingBytes?: Uint8Array }> {
  const digest = sha256Hex(bytes);
  try {
    await store.put(key, bytes, { ifNoneMatch: '*', signal }, contentType, { ...extraMetadata, sha256: digest });
    return { written: true, sha256: digest, bytes: bytes.byteLength };
  } catch (error) {
    if (!isPreconditionConflict(error)) throw error;
    const maxRead = equivalentExisting ? Math.max(bytes.byteLength + 1024, 65_536) : bytes.byteLength + 1;
    const existing = await store.get(key, undefined, maxRead, signal);
    if (!existing) {
      throw new Error(`Immutable archive conflict with missing payload: ${key}`, { cause: error });
    }
    const existingDigest = sha256Hex(existing.bytes);
    if (existing.bytes.byteLength === bytes.byteLength && existingDigest === digest) {
      return { written: false, sha256: digest, bytes: bytes.byteLength, existingBytes: existing.bytes };
    }
    if (equivalentExisting && equivalentExisting(existing.bytes)) {
      return { written: false, sha256: existingDigest, bytes: existing.bytes.byteLength, existingBytes: existing.bytes };
    }
    throw new Error(`Immutable archive conflict with different payload: ${key}`, { cause: error });
  }
}

/* Match the S3 prefix, delimiter, exclusive cursor and byte order on local ASCII object keys. */
export function listedObjects(rows: Iterable<ArchiveListedObject>, prefix: string, window: ListWindow = {}): ArchiveListedObject[] {
  const found = new Map<string, ArchiveListedObject>();
  for (const row of rows) {
    if (!row.key.startsWith(prefix)) continue;
    const end = window.delimiter ? row.key.indexOf(window.delimiter, prefix.length) : -1;
    const key = end < 0 ? row.key : row.key.slice(0, end + 1);
    if (key > (window.startAfter ?? '')) found.set(key, end < 0 ? row : { key });
  }
  const keys = [...found.keys()].sort();
  return (window.limit ? keys.slice(0, window.limit) : keys).map(key => found.get(key)!);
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
    async list(prefix, signal, window) {
      signal?.throwIfAborted();
      return listedObjects([...raw].map(([key, v]) => ({ key, size: v.bytes.byteLength })), prefix, window);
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
