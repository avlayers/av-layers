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

/** Why a lookup found nothing it could use; temporary (#2529). */
export type StorageMiss = 'none' | 'timeout' | 'headers' | 'expired' | 'digest' | 'error';
/** Read bounded internal cache bytes, preserving the originating absolute deadline. */
export async function matchStorageBytes(key: string, limit: number, ctx: WaitContext | undefined, signal: AbortSignal, options?: { reserved?: boolean; missed?: (why: StorageMiss) => void }): Promise<StoredBytes | undefined> {
  const store = target(key, ctx);
  if (!store) return;
  const timeouts = ctx?.metrics?.cacheMatchTimeouts ?? 0;
  const hit = await matchCache(store.cache, store.request, ctx?.metrics);
  const missed = options?.missed ?? (() => {});
  let release: (() => void) | undefined;
  try {
    signal.throwIfAborted();
    if (!hit?.body) { missed((ctx?.metrics?.cacheMatchTimeouts ?? 0) > timeouts ? 'timeout' : 'none'); return; }
    const until = Number(hit.headers.get('x-av-until'));
    const length = Number(hit.headers.get('x-av-bytes'));
    const digest = hit.headers.get('x-av-sha256');
    if (!Number.isSafeInteger(until) || !Number.isSafeInteger(length) || length < 1 || length > limit || !digest || !SHA256_HEX.test(digest)) { missed('headers'); return; }
    if (until <= Date.now()) { missed('expired'); return; }
    if (!options?.reserved) release = reserveAllocation(length * 3);
    const bytes = await readBoundedStream(hit.body, length, undefined, { signal, exactLength: true, reserved: true });
    if (await sha256Hex(bytes) !== digest) { missed('digest'); return; }
    if (until <= Date.now()) { missed('expired'); return; }
    signal.throwIfAborted();
    return { bytes, until, sha256: digest, etag: hit.headers.get('x-av-etag') ?? undefined };
  } catch {
    signal.throwIfAborted();
    missed('error');
    return;
  } finally { release?.(); void hit?.body?.cancel().catch(() => {}); }
}

/**
 * Optional writes retain their byte permit until Cache API settlement, and are skipped when fills hold their share of the pool.
 * When `value.verifiedSha256` is a valid 64-hex digest already cryptographically verified over `value.bytes`, it is reused directly;
 * otherwise `value.bytes` is hashed before storing. Resolves with whether the copy was stored; a failed write is swallowed.
 */
export async function storeStorageBytes(key: string, value: StoreStorageBytes, ctx?: WaitContext): Promise<'stored' | 'skipped' | 'failed'> {
  const store = target(key, ctx);
  if (!store || value.until <= Date.now() || !value.bytes.byteLength) return 'skipped';
  let release: (() => void) | undefined;
  try {
    release = reserveOptionalAllocation(value.bytes.byteLength * 2);
    if (!release) return 'skipped';
    const digest = value.verifiedSha256 && SHA256_HEX.test(value.verifiedSha256) ? value.verifiedSha256 : await sha256Hex(value.bytes);
    const headers = new Headers({ 'content-type': 'application/octet-stream', 'content-length': String(value.bytes.byteLength),
      'x-av-bytes': String(value.bytes.byteLength), 'x-av-until': String(value.until), 'x-av-sha256': digest,
      'date': new Date().toUTCString(), 'cache-control': `public, max-age=${Math.max(0, Math.floor((value.until - Date.now()) / 1000))}` });
    if (value.etag) headers.set('x-av-etag', value.etag);
    if (value.until <= Date.now()) return 'skipped';
    await store.cache.put(store.request, new Response(value.bytes, { headers }));
    return 'stored';
  } catch { /* Storage cache population is optional. */ return 'failed'; }
  finally { release?.(); }
}
