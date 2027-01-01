/**
 * A model pointer shared by every isolate. The `caches.default` copy is seen by few isolates in a data center (#2529), while the
 * Worker's own tiered cache is shared, so the pointer is read through a loopback entrypoint that this cache fronts. It cannot be
 * routed from the internet.
 *
 * A copy carries the absolute time it stops being used, at most `POINTER_TTL_MS` after its R2 read began. Readers check that time, so
 * a build that left the pointer stops being admitted within `POINTER_TTL_MS` whatever the cache returns.
 */
import { WorkerEntrypoint } from 'cloudflare:workers';
import { MAX_POINTER_BYTES, MODEL_ID_PATTERN, sha256Hex, storedModelPointerSchema, type ModelId, type StoredModelPointer } from '@av/contracts';
import { getR2Object, parseBoundedJson, readObjectBytes } from './resources';
import { storedBytesHeaders, verifiedStoredBytes } from './storage-cache';

export const POINTER_TTL_MS = 15_000;
/** How long the shared cache keeps a copy, s; `must-revalidate` stops it serving one past that on an error. */
const SHARED_MAX_AGE_S = 10;
/** Set to `none` on the authoritative answer that a model has no pointer. */
const POINTER_HEADER = 'x-av-pointer';

/** The stored pointer of `model`, as the shared cache keeps it. */
export async function pointerCopyResponse(bucket: R2Bucket, path: string, signal?: AbortSignal): Promise<Response> {
  const model = path.startsWith('/models/') ? path.slice('/models/'.length) : '';
  const uncached = { 'cloudflare-cdn-cache-control': 'no-store' };
  if (!MODEL_ID_PATTERN.test(model)) return new Response(null, { status: 400, headers: uncached });
  const readAt = Date.now();
  const object = await getR2Object(bucket, `catalog/${model}/latest.json`);
  if (!object) return new Response(null, { status: 404, headers: { ...uncached, [POINTER_HEADER]: 'none' } });
  const bytes = await readObjectBytes(object, MAX_POINTER_BYTES, false, undefined, signal);
  const headers = await storedBytesHeaders(bytes, readAt + POINTER_TTL_MS);
  headers.set('cloudflare-cdn-cache-control', `max-age=${SHARED_MAX_AGE_S}, must-revalidate`);
  return new Response(bytes, { headers });
}

/** @public The loopback entrypoint, exported from the Worker's main module. */
export class PointerCopy extends WorkerEntrypoint<{ BUCKET: R2Bucket }> {
  override async fetch(request: Request): Promise<Response> {
    return pointerCopyResponse(this.env.BUCKET, new URL(request.url).pathname, request.signal);
  }
}

interface SharedPointer { readonly pointer: StoredModelPointer; readonly until: number; readonly identity: string }

/** The shared copy of `model`'s pointer; `none` if it has none, undefined if the copy is missing, wrong or no longer live. */
async function readPointerCopy(copies: Fetcher, model: ModelId, signal: AbortSignal): Promise<SharedPointer | 'none' | undefined> {
  let answer: Response;
  try { answer = await copies.fetch(`https://pointer/models/${model}`, { signal }); }
  catch { signal.throwIfAborted(); return; }
  if (answer.status === 404 && answer.headers.get(POINTER_HEADER) === 'none') { void answer.body?.cancel().catch(() => {}); return 'none'; }
  if (answer.status !== 200) { void answer.body?.cancel().catch(() => {}); return; }
  const stored = await verifiedStoredBytes(answer, MAX_POINTER_BYTES, signal);
  // A copy from a clock far ahead would outlive the bound.
  if (!stored || stored.until > Date.now() + POINTER_TTL_MS) return;
  try {
    const pointer = storedModelPointerSchema.parse(parseBoundedJson(stored.bytes));
    if (pointer.model !== model) return;
    const identity = await sha256Hex(new TextEncoder().encode(JSON.stringify(pointer)));
    signal.throwIfAborted();
    return stored.until > Date.now() ? { pointer, until: stored.until, identity } : undefined;
  } catch { signal.throwIfAborted(); return; }
}

/** Wait for the shared copy before reading R2 as well, ms. A cache hit answers sooner (to be set from the measured p95). */
const HEDGE_MS = 40;

/**
 * The shared copy of `model`'s pointer, or `direct()` (the R2 read) when the copy is late or has nothing. The loser is cancelled or
 * its answer discarded, so it holds no connection. A failed copy only starts `direct`; a `direct` error is the answer's, as before.
 */
export function sharedPointer<D>(copies: Fetcher, model: ModelId, direct: () => Promise<D>, signal: AbortSignal,
  discard: (value: D) => void): Promise<{ copy: SharedPointer | 'none' } | { direct: D }> {
  const copying = new AbortController();
  return new Promise((resolve, reject) => {
    let done = false, directing: Promise<D> | undefined;
    const settle = (finish: () => void): boolean => {
      if (done) return false;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      copying.abort(signal.reason);
      finish();
      return true;
    };
    const stop = () => settle(() => reject(signal.reason));
    const startDirect = () => {
      if (directing || done) return;
      directing = direct();
      directing.then(value => { if (!settle(() => resolve({ direct: value }))) discard(value); },
        (error: unknown) => { settle(() => reject(error)); });
    };
    const timer = setTimeout(startDirect, HEDGE_MS);
    if (signal.aborted) { stop(); return; }
    signal.addEventListener('abort', stop, { once: true });
    readPointerCopy(copies, model, copying.signal).then(value => {
      if (value === undefined) startDirect();
      else settle(() => resolve({ copy: value }));
    }, startDirect);
  });
}
