import { createHash } from 'node:crypto';
import type { ObjectStorage } from './storage.js';
import { runConcurrent } from './concurrent.js';
import { setTimeout } from 'node:timers/promises';

export interface ObjectReceipt { key: string; bytes: number; sha256: string; etag: string }
// HEADs move no bodies; uploads each hold a file and an SDK copy.
const MAX_RECEIPT_HEAD_OPERATIONS = 16;
const MAX_UPLOAD_OPERATIONS = 4;
// Resends after 1, 2, 4, 8 and 8 s.
const CONFLICT_RETRIES = 5;
// A `createFirst` write sends one conditional PUT and is proved by the ETag it returns. Above this size, or once a store
// has refused one (a resumed shard meets mostly existing objects), the HEAD comes first so no body is sent in vain.
const CREATE_FIRST_MAX_BYTES = 8 * 1024 * 1024;
const refusedCreate = new WeakSet<object>();

/** SHA-256 of a remote object, read in 4 MiB ranges pinned to `head.etag`. */
export async function hashRemoteObject(store: Pick<ObjectStorage, 'get'>, key: string, head: { size: number; etag: string }, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  for (let offset = 0; offset < head.size; offset += 4 * 1024 * 1024) {
    signal?.throwIfAborted();
    const length = Math.min(4 * 1024 * 1024, head.size - offset);
    const part = await store.get(key, { offset, length }, length, signal, undefined, { etag: head.etag, bytes: head.size });
    signal?.throwIfAborted();
    if (!part || part.bytes.byteLength !== length || part.etag !== head.etag) throw new Error(`Remote object range mismatch: ${key}`);
    hash.update(part.bytes);
  }
  return hash.digest('hex');
}

function validateReceipts(receipts: readonly ObjectReceipt[]): Map<string, ObjectReceipt> {
  const byKey = new Map<string, ObjectReceipt>();
  for (const receipt of receipts) {
    if (byKey.has(receipt.key) || !Number.isSafeInteger(receipt.bytes) || receipt.bytes < 1 || !/^[a-f0-9]{64}$/.test(receipt.sha256) || !receipt.etag) throw new Error('Invalid object receipt');
    byKey.set(receipt.key, receipt);
  }
  return byKey;
}

export async function verifyObjectReceipts(store: Pick<ObjectStorage, 'head'>, receipts: readonly ObjectReceipt[], signal?: AbortSignal): Promise<void> {
  validateReceipts(receipts);
  await runConcurrent(receipts, MAX_RECEIPT_HEAD_OPERATIONS, async receipt => {
    signal?.throwIfAborted();
    const head = await store.head(receipt.key, signal);
    signal?.throwIfAborted();
    if (!head || head.size !== receipt.bytes || head.etag !== receipt.etag || head.metadata?.sha256 !== receipt.sha256) throw new Error(`Remote object receipt mismatch: ${receipt.key}`);
  });
}

/** Verify every receipt under `prefix` against one paged listing (same keys, sizes and ETags), rejecting unexpected extra keys. */
export async function verifyPrefixReceipts(
  store: Pick<ObjectStorage, 'list'>,
  prefix: string,
  receipts: readonly ObjectReceipt[],
  signal?: AbortSignal,
  expectedExtraKeys: ReadonlySet<string> = new Set()
): Promise<void> {
  if (!prefix.endsWith('/')) throw new Error('Invalid object receipt prefix');
  const byKey = validateReceipts(receipts);
  for (const key of byKey.keys()) {
    if (!key.startsWith(prefix)) throw new Error('Invalid object receipt');
  }
  signal?.throwIfAborted();
  const listed = await store.list(prefix, signal);
  signal?.throwIfAborted();
  const seen = new Set<string>();
  let matched = 0;
  for (const item of listed) {
    if (!item.key.startsWith(prefix) || seen.has(item.key)) throw new Error(`Invalid remote object listing: ${item.key}`);
    seen.add(item.key);
    const receipt = byKey.get(item.key);
    if (receipt) {
      if (item.size !== receipt.bytes || item.etag !== receipt.etag) throw new Error(`Remote object receipt mismatch: ${item.key}`);
      matched++;
    } else if (!expectedExtraKeys.has(item.key)) {
      throw new Error(`Unexpected remote object: ${item.key}`);
    }
  }
  if (matched !== byKey.size) {
    for (const key of byKey.keys()) {
      if (!seen.has(key)) throw new Error(`Remote object receipt mismatch: ${key}`);
    }
  }
}

/**
 * Writes `bytes` once under an immutable key and returns its receipt. `expectedSha256` rejects changed local bytes
 * before any request. A retry proves every byte of an existing object and never overwrites it;
 * `requireDigestMetadata` also requires its `sha256` metadata. `createFirst`, for objects that are new on a normal run,
 * sends the PUT first (see CREATE_FIRST_MAX_BYTES): R2 refuses a body whose Content-MD5 differs, so a returned MD5 ETag
 * proves the stored bytes.
 */
export async function writeImmutable(store: Pick<ObjectStorage, 'get' | 'head' | 'put'>, key: string, bytes: Uint8Array, options: {
  contentType: string; signal?: AbortSignal; expectedSha256?: string; requireDigestMetadata?: boolean; createFirst?: boolean;
}): Promise<ObjectReceipt> {
  const { contentType, signal, expectedSha256, requireDigestMetadata = false } = options;
  signal?.throwIfAborted();
  const sha = createHash('sha256').update(bytes).digest('hex');
  if (expectedSha256 !== undefined && sha !== expectedSha256) throw new Error(`Local hash mismatch: ${key}`);
  const md5 = createHash('md5').update(bytes).digest();
  const proveExisting = async (): Promise<ObjectReceipt | null> => {
    signal?.throwIfAborted();
    const head = await store.head(key, signal);
    if (!head) return null;
    if (head.size !== bytes.byteLength) throw new Error(`Immutable object size mismatch: ${key}`);
    if (requireDigestMetadata && head.metadata?.sha256 !== sha) throw new Error(`Immutable object digest metadata mismatch: ${key}`);
    if (await hashRemoteObject(store, key, head, signal) !== sha) throw new Error(`Immutable object hash mismatch: ${key}`);
    return { key, bytes: head.size, sha256: sha, etag: head.etag };
  };
  const createFirst = options.createFirst === true && bytes.byteLength <= CREATE_FIRST_MAX_BYTES && !refusedCreate.has(store);
  if (!createFirst) {
    const existing = await proveExisting();
    if (existing) return existing;
  }
  signal?.throwIfAborted();
  let returnedEtag: string | void;
  // R2 can answer a conditional create with 409 (under the builds/ lock) or 412 while HEAD still finds no object, e.g.
  // while another write of the key commits. If-None-Match: * never overwrites, so wait and send it again.
  for (let attempt = 0; ; attempt++) {
    try { returnedEtag = await store.put(key, bytes, { ifNoneMatch: '*', signal }, contentType, md5.toString('base64'), { sha256: sha }); break; }
    catch (error) {
      // A timeout or abort can follow a successful create. Reconcile before deciding whether to retry.
      const status = (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode, refused = status === 409 || status === 412;
      const existing = await proveExisting();
      if (existing) {
        if (createFirst && refused) refusedCreate.add(store);
        return existing;
      }
      if (!refused) throw error;
      if (attempt === CONFLICT_RETRIES) throw new Error(`Immutable PUT conflict (HTTP ${status}) with no object: ${key}`, { cause: error });
      // The ray id and body let Cloudflare trace a 409 that no XML error explains.
      const { $response, $responseBodyText } = error as { $response?: { headers?: Record<string, string> }; $responseBodyText?: string };
      console.warn(JSON.stringify({ event: 'r2-conflict-resend', key, attempt: attempt + 1, status, ray: $response?.headers?.['cf-ray'], body: $responseBodyText?.slice(0, 200) }));
      await setTimeout(Math.min(1000 * 2 ** attempt, 8000), undefined, { signal });
    }
  }
  signal?.throwIfAborted();
  const etag = `"${md5.toString('hex')}"`;
  if (createFirst && returnedEtag !== undefined) {
    if (returnedEtag !== etag) throw new Error(`R2 single-PUT MD5 ETag mismatch: ${key}`);
    return { key, bytes: bytes.byteLength, sha256: sha, etag };
  }
  const head = await store.head(key, signal);
  if (!head || head.size !== bytes.byteLength || head.etag !== etag) throw new Error(`R2 single-PUT MD5 ETag or size mismatch: ${key}`);
  if (requireDigestMetadata && head.metadata?.sha256 !== sha) throw new Error(`Immutable object digest metadata mismatch: ${key}`);
  const length = Math.min(bytes.byteLength, 32), tail = await store.get(key, { offset: bytes.byteLength - length, length }, length, signal);
  if (!tail || tail.etag !== etag || !Buffer.from(tail.bytes).equals(bytes.subarray(bytes.byteLength - length))) throw new Error(`R2 tail or ETag mismatch: ${key}`);
  return { key, bytes: head.size, sha256: sha, etag: head.etag };
}

/** Reservations include the file and an SDK/transport copy; stop admission and drain on failure. */
export async function uploadBounded<T extends { size: number }>(items: readonly T[], limitBytes: number, run: (item: T) => Promise<void>, concurrency = MAX_UPLOAD_OPERATIONS): Promise<void> {
  if (!Number.isSafeInteger(limitBytes) || limitBytes < 1) throw new Error('Invalid upload byte budget');
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > MAX_UPLOAD_OPERATIONS) throw new Error('Invalid upload concurrency');
  if (items.some(item => !Number.isSafeInteger(item.size * 2) || item.size <= 0 || item.size * 2 > limitBytes)) throw new Error('Upload reservation exceeds byte budget');
  const jobs = new Set<Promise<void>>();
  let reserved = 0, failed = false, failure: unknown;
  for (const item of items) {
    const charge = item.size * 2;
    while (!failed && (jobs.size >= concurrency || reserved + charge > limitBytes)) await Promise.race(jobs);
    if (failed) break;
    reserved += charge;
    const job = Promise.resolve().then(() => run(item)).catch(error => { if (!failed) { failed = true; failure = error; } }).finally(() => { reserved -= charge; jobs.delete(job); });
    jobs.add(job);
  }
  await Promise.all(jobs);
  if (failed) throw failure;
}
