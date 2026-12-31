import { createHash } from 'node:crypto';
import type { ObjectStorage } from '../apps/batch/src/storage.js';

type Range = { offset: number; length: number };
type Head = { size: number; etag: string; metadata?: Record<string, string> };
/** A stored object; one seeded without an `etag` answers the MD5 of its current bytes, and without `lastModified` lists as 1970. */
interface StoredObject { bytes: Uint8Array; etag?: string; lastModified?: Date; metadata?: Record<string, string> }

/** A copy of the same type, so a Buffer stays a Buffer (whose `slice` is a view). */
const copy = (bytes: Uint8Array): Uint8Array => bytes instanceof Buffer ? Buffer.from(bytes) : bytes.slice();

export const md5Etag = (bytes: Uint8Array): string => `"${createHash('md5').update(bytes).digest('hex')}"`;

/** In-memory `ObjectStorage`: conditional PUTs with MD5 ETags and Content-MD5 checks, ranged reads within `maxBytes`, and fault hooks. */
export class MemoryStorage implements ObjectStorage {
  objects = new Map<string, StoredObject>();
  /** Keys read by `get`, in order. */
  gets: string[] = [];
  checksums: string[] = [];
  /** A PUT of this key throws before storing. */
  failKey = '';
  beforePut?: (key: string) => void | Promise<void>;
  /** Runs once the object is stored; a throw models a lost PUT response. */
  afterPut?: (key: string) => void | Promise<void>;
  headOverride?: (key: string, result: Head | null) => Head | null;
  /** The Last-Modified time of each new object. */
  clock = (): Date => new Date();

  /** Stores `bytes` (by reference, so tests can corrupt them in place) with no precondition. */
  set(key: string, bytes: Uint8Array, entry: Partial<Omit<StoredObject, 'bytes'>> = {}): void {
    this.objects.set(key, { bytes, lastModified: this.clock(), ...entry });
  }
  bytes(key: string): Uint8Array | undefined { return this.objects.get(key)?.bytes; }
  etag(key: string): string | undefined {
    const object = this.objects.get(key);
    return object && (object.etag ?? md5Etag(object.bytes));
  }

  async get(key: string, range?: Range, maxBytes = Infinity, signal?: AbortSignal) {
    signal?.throwIfAborted();
    this.gets.push(key);
    const object = this.objects.get(key);
    if (!object) return null;
    const bytes = copy(range ? object.bytes.subarray(range.offset, range.offset + range.length) : object.bytes);
    if (bytes.byteLength > maxBytes) throw new Error('Read byte budget exceeded');
    return { bytes, etag: this.etag(key)! };
  }
  async head(key: string) {
    const object = this.objects.get(key);
    const result = object ? { size: object.bytes.length, etag: this.etag(key)!, ...(object.metadata ? { metadata: object.metadata } : {}) } : null;
    return this.headOverride ? this.headOverride(key, result) : result;
  }
  async put(key: string, bytes: Uint8Array, condition: { ifMatch?: string; ifNoneMatch?: '*' }, _contentType?: string, contentMd5?: string, metadata?: Record<string, string>): Promise<string | void> {
    if (key === this.failKey) throw new Error('injected failure');
    await this.beforePut?.(key);
    const md5 = createHash('md5').update(bytes).digest();
    if (contentMd5) {
      this.checksums.push(contentMd5);
      if (contentMd5 !== md5.toString('base64')) throw new Error('bad Content-MD5');
    }
    const existing = this.objects.has(key);
    if ((condition.ifNoneMatch && existing) || (condition.ifMatch && this.etag(key) !== condition.ifMatch)) {
      throw Object.assign(new Error('precondition failed'), { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } });
    }
    this.objects.set(key, { bytes: copy(bytes), etag: `"${md5.toString('hex')}"`, lastModified: this.clock(), ...(metadata ? { metadata: { ...metadata } } : {}) });
    await this.afterPut?.(key);
    return this.etag(key);
  }
  async list(prefix: string): ReturnType<ObjectStorage['list']> {
    return [...this.objects].filter(([key]) => key.startsWith(prefix)).map(([key, object]) => ({ key, size: object.bytes.length, etag: this.etag(key)!, lastModified: object.lastModified ?? new Date(0) }));
  }
  async delete(keys: string[]) { for (const key of keys) this.objects.delete(key); }
}
