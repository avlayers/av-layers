import { sha256Hex } from '@av/contracts';
import { edgeCache, matchCache, readBoundedStream, reserveAllocation, reserveOptionalAllocation, type WaitContext } from './resources';

interface StoredBytes { bytes: Uint8Array; until: number; etag?: string; sha256?: string }
interface StoreStorageBytes {
  readonly bytes: Uint8Array;
  readonly until: number;
  readonly etag?: string;
  /**
   * Hex SHA-256 already cryptographically verified over `bytes` (e.g. via `readVerifiedObject`).
   * Callers MUST NOT pass an unverified or canonicalized digest; a mismatched digest would poison
   * the Cache API entry into permanent verification misses on `matchStorageBytes`.
   */
  readonly verifiedSha256?: string;
}
const SHA256_HEX = /^[a-f0-9]{64}$/;

function target(key: string, ctx?: WaitContext): { cache: Cache; request: Request } | undefined {
  const cache = edgeCache();
  if (!cache || !ctx?.cacheOrigin || ctx.responseCacheEnabled === false) return;
  return { cache, request: new Request(`${ctx.cacheOrigin}/__av-storage/v1/${encodeURIComponent(key)}`) };
}

/** Read bounded internal cache bytes, preserving the originating absolute deadline. */
export async function matchStorageBytes(key: string, limit: number, ctx: WaitContext | undefined, signal: AbortSignal, options?: { reserved?: boolean }): Promise<StoredBytes | undefined> {
  const store = target(key, ctx);
  if (!store) return;
  return verifiedStoredBytes(await matchCache(store.cache, store.request, ctx?.metrics), limit, signal, options);
}

/**
 * The bytes of a stored copy (`x-av-until`, `x-av-bytes`, `x-av-sha256`), when they are whole, match their digest and are still live.
 * Anything else is undefined, except an abort. The body is always released.
 */
export async function verifiedStoredBytes(hit: Response | undefined, limit: number, signal: AbortSignal, options?: { reserved?: boolean }): Promise<StoredBytes | undefined> {
  let release: (() => void) | undefined;
  try {
    signal.throwIfAborted();
    if (!hit?.body) return;
    const until = Number(hit.headers.get('x-av-until'));
    const length = Number(hit.headers.get('x-av-bytes'));
    const digest = hit.headers.get('x-av-sha256');
    if (!Number.isSafeInteger(until) || until <= Date.now() || !Number.isSafeInteger(length) || length < 1 || length > limit || !digest || !SHA256_HEX.test(digest)) return;
    if (!options?.reserved) release = reserveAllocation(length * 3);
    const bytes = await readBoundedStream(hit.body, length, undefined, { signal, exactLength: true, reserved: true });
    if (await sha256Hex(bytes) !== digest || until <= Date.now()) return;
    signal.throwIfAborted();
    return { bytes, until, sha256: digest, etag: hit.headers.get('x-av-etag') ?? undefined };
  } catch {
    signal.throwIfAborted();
    return;
  } finally { release?.(); void hit?.body?.cancel().catch(() => {}); }
}

/** The headers of a stored copy of `bytes` that is live until `until`. */
export async function storedBytesHeaders(bytes: Uint8Array, until: number, verifiedSha256?: string): Promise<Headers> {
  const digest = verifiedSha256 && SHA256_HEX.test(verifiedSha256) ? verifiedSha256 : await sha256Hex(bytes);
  return new Headers({ 'content-type': 'application/octet-stream', 'content-length': String(bytes.byteLength),
    'x-av-bytes': String(bytes.byteLength), 'x-av-until': String(until), 'x-av-sha256': digest });
}

/**
 * Optional writes retain their byte permit until Cache API settlement, and are skipped when fills hold their share of the pool.
 * When `value.verifiedSha256` is a valid 64-hex digest already cryptographically verified over `value.bytes`, it is reused directly;
 * otherwise `value.bytes` is hashed before storing.
 */
export async function storeStorageBytes(key: string, value: StoreStorageBytes, ctx?: WaitContext): Promise<void> {
  const store = target(key, ctx);
  if (!store || value.until <= Date.now() || !value.bytes.byteLength) return;
  let release: (() => void) | undefined;
  try {
    release = reserveOptionalAllocation(value.bytes.byteLength * 2);
    if (!release) return;
    const headers = await storedBytesHeaders(value.bytes, value.until, value.verifiedSha256);
    headers.set('date', new Date().toUTCString());
    headers.set('cache-control', `public, max-age=${Math.max(0, Math.floor((value.until - Date.now()) / 1000))}`);
    if (value.etag) headers.set('x-av-etag', value.etag);
    if (value.until > Date.now()) await store.cache.put(store.request, new Response(value.bytes, { headers }));
  } catch { /* Storage cache population is optional. */ }
  finally { release?.(); }
}
