import { ClientRequest, IncomingMessage } from 'node:http';
import { addAbortSignal, Readable } from 'node:stream';
import { GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import pRetry from 'p-retry';
import type { ArchiveReadStore, ArchiveWriteStore } from './storage.js';

const MAX_LIST_PAGES = 1000;
const MAX_XML_BYTES = 16 * 1024 * 1024;
const TRANSIENT = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN',
  'ERR_STREAM_PREMATURE_CLOSE', 'TimeoutError', 'RequestTimeout', 'SlowDown', 'ServiceUnavailable', 'InternalError'
]);

interface R2StoreConfig {
  readonly accountId: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly endpoint?: string;
  readonly maxAttempts?: number;
  readonly retryBaseDelayMs?: number;
  readonly attemptTimeoutMs?: number;
}

class ShortRead extends Error {}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { name, code } = error as { name?: unknown; code?: unknown };
  return name === 'AbortError' || code === 'ABORT_ERR';
}

function transient(error: Error): boolean {
  if (error instanceof S3ServiceException) {
    if (error.name === 'AccessDenied') return false;
    return [408, 429, 500, 502, 503, 504].includes(error.$metadata.httpStatusCode ?? 0) || TRANSIENT.has(error.name);
  }
  return error instanceof ShortRead || TRANSIENT.has(error.name) || TRANSIENT.has((error as NodeJS.ErrnoException).code ?? '');
}

const etag = (raw = '') => raw.replace(/^W\//, '').replace(/^"+|"+$/g, '');

function checkLength(length: number | undefined, key: string) {
  if (length !== undefined && (!Number.isSafeInteger(length) || length < 0)) throw new Error(`Invalid Content-Length for ${key}`);
}

/** The SDK buffers XML before returning a page. Bound both that stream and GETs, including chunked replies. */
async function readBytes(body: Readable, limit: number, key: string, length?: number): Promise<Uint8Array> {
  try {
    checkLength(length, key);
    if (length !== undefined && length > limit) throw new Error(`R2 object exceeds maxBytes: ${key}`);
    const out = length !== undefined && Number.isFinite(limit) ? new Uint8Array(length) : undefined;
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of body as AsyncIterable<Uint8Array>) {
      if (chunk.byteLength > limit - total) throw new Error(`R2 stream exceeds maxBytes: ${key}`);
      if (out) out.set(chunk, total); else chunks.push(chunk);
      total += chunk.byteLength;
    }
    if (length !== undefined && total !== length) throw new ShortRead(`R2 truncated response for ${key}`);
    if (out) return out;
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes;
  } finally { body.destroy(); }
}

/** Cloudflare R2 archive writes are conditional on the key being absent. */
export function createR2ArchiveStore(config: R2StoreConfig): ArchiveWriteStore {
  const {
    accountId, bucket, accessKeyId, secretAccessKey,
    endpoint = `https://${accountId}.r2.cloudflarestorage.com`,
    maxAttempts = 5,
    retryBaseDelayMs = 250,
    attemptTimeoutMs = 45_000
  } = config;
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(accountId)) throw new Error('Invalid Cloudflare accountId');
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error(`Invalid R2 bucket name: ${bucket}`);
  if (!accessKeyId || !secretAccessKey) throw new Error('Missing R2 S3 credentials');
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) throw new RangeError('Invalid maxAttempts');
  if (!Number.isFinite(retryBaseDelayMs) || retryBaseDelayMs < 0) throw new RangeError('Invalid retryBaseDelayMs');
  if (!Number.isSafeInteger(attemptTimeoutMs) || attemptTimeoutMs < 100) throw new RangeError('Invalid attemptTimeoutMs');

  const client = new S3Client({
    region: 'auto', endpoint: new URL(endpoint).origin, forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
    maxAttempts: 1,
    streamCollector: body => {
      // Preserve HTTP errors even when a gateway returned HTML in place of S3 XML.
      if (body instanceof IncomingMessage && (body.statusCode ?? 0) >= 300) {
        body.destroy();
        return Promise.resolve(new Uint8Array());
      }
      // HEAD reports the object's size, never the response body's.
      const length = body instanceof IncomingMessage && 'req' in body && body.req instanceof ClientRequest && body.req.method === 'GET'
        ? body.headers['content-length'] : undefined;
      return readBytes(body, MAX_XML_BYTES, 'XML', length === undefined ? undefined : Number(length));
    }
  });

  // One deadline covers the request and its body. A short stream starts a fresh signed request.
  function retry<T>(signal: AbortSignal | undefined, run: (attempt: AbortSignal) => Promise<T>): Promise<T> {
    return pRetry(async () => {
      const timeout = AbortSignal.timeout(attemptTimeoutMs);
      const attempt = signal ? AbortSignal.any([signal, timeout]) : timeout;
      try {
        const result = await run(attempt);
        attempt.throwIfAborted();
        return result;
      } catch (error) {
        if (attempt.aborted && isAbortError(error)) attempt.throwIfAborted();
        throw error;
      }
    }, {
      signal, retries: maxAttempts - 1, minTimeout: retryBaseDelayMs, maxTimeout: 30_000, randomize: true,
      shouldRetry: ({ error }) => transient(error)
    });
  }

  function missing(error: unknown): null {
    if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404) return null;
    throw error;
  }

  return {
    async get(key, range, maxBytes = Infinity, signal) {
      if (maxBytes !== Infinity && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) throw new RangeError('Invalid maxBytes');
      let Range: string | undefined;
      if (range) {
        const { offset, length } = range, end = offset + length - 1;
        if (![offset, length, end].every(Number.isSafeInteger) || offset < 0 || length <= 0) throw new RangeError(`Invalid byte range for ${key}`);
        Range = `bytes=${offset}-${end}`;
      }
      return retry(signal, async abortSignal => {
        const { Body, ContentLength, ContentRange, ETag, $metadata } = await client.send(
          new GetObjectCommand({ Bucket: bucket, Key: key, Range }), { abortSignal });
        if (!(Body instanceof Readable)) throw new ShortRead(`R2 missing body for ${key}`);
        if ($metadata.httpStatusCode !== (range ? 206 : 200)) {
          Body.destroy();
          throw new Error(`R2 GET ${key} expected HTTP ${range ? 206 : 200}, got ${$metadata.httpStatusCode}`);
        }
        const limit = range ? Math.min(range.length, maxBytes) : maxBytes;
        const bytes = await readBytes(addAbortSignal(abortSignal, Body), limit, key, ContentLength);
        if (range && bytes.byteLength !== range.length) throw new ShortRead(`R2 range length mismatch: ${key}`);
        if (range) {
          const end = range.offset + range.length - 1;
          const match = /^bytes (\d+)-(\d+)\/(\*|\d+)$/.exec(ContentRange ?? '');
          if (!match || Number(match[1]) !== range.offset || Number(match[2]) !== end
            || (match[3] !== '*' && (!Number.isSafeInteger(Number(match[3])) || Number(match[3]) <= end))) {
            throw new Error(`R2 Content-Range mismatch for ${key}: ${ContentRange}`);
          }
        }
        return { bytes, etag: etag(ETag) };
      }).catch(missing);
    },

    head(key, signal) {
      return retry(signal, async abortSignal => {
        const { ContentLength, ETag, Metadata, $metadata } = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), { abortSignal });
        if ($metadata.httpStatusCode !== 200) throw new Error(`R2 HEAD ${key} returned HTTP ${$metadata.httpStatusCode}`);
        checkLength(ContentLength, key);
        return { size: ContentLength ?? -1, etag: etag(ETag), metadata: Metadata ?? {} };
      }).catch(missing);
    },

    async list(prefix, signal, window) {
      const items: Awaited<ReturnType<ArchiveReadStore['list']>> = [];
      const seen = new Set<string>();
      let token: string | undefined;
      for (let page = 0; page < MAX_LIST_PAGES; page++) {
        const result = await retry(signal, async abortSignal => {
          const data = await client.send(new ListObjectsV2Command({
            Bucket: bucket, Prefix: prefix, ContinuationToken: token, StartAfter: token ? undefined : window?.startAfter,
            MaxKeys: window?.limit, Delimiter: window?.delimiter
          }), { abortSignal });
          if (data.$metadata.httpStatusCode !== 200 || data.IsTruncated === undefined) throw new ShortRead(`Incomplete R2 listing: ${prefix}`);
          return data;
        });
        for (const { Key, Size, LastModified } of result.Contents ?? []) {
          if (!Key) throw new Error(`Missing R2 key: ${prefix}`);
          items.push({ key: Key, size: Size, lastModified: LastModified });
        }
        for (const { Prefix } of result.CommonPrefixes ?? []) {
          if (!Prefix) throw new Error(`Missing R2 prefix: ${prefix}`);
          items.push({ key: Prefix });
        }
        if (window?.limit && items.length >= window.limit) return items.slice(0, window.limit);
        if (!result.IsTruncated) return items;
        token = result.NextContinuationToken;
        if (!token || seen.has(token)) throw new Error(`R2 LIST ${prefix} returned empty or repeated NextContinuationToken`);
        seen.add(token);
      }
      throw new Error(`R2 LIST ${prefix} exceeded ${MAX_LIST_PAGES} pages without completing`);
    },

    async put(key, bytes, condition, contentType = 'application/octet-stream', metadata) {
      if (condition.ifNoneMatch !== '*') throw new Error('Archive store only supports immutable If-None-Match: "*" writes');
      if (/[\r\n\0]/.test(contentType)) throw new Error('Invalid R2 content type');
      for (const [name, value] of Object.entries(metadata ?? {})) {
        if (!/^[a-z0-9_-]+$/i.test(name)) throw new Error(`Invalid R2 metadata key: ${name}`);
        if (/[\r\n\0]/.test(value)) throw new Error(`Invalid R2 metadata value for ${name}`);
      }
      await retry(condition.signal, async abortSignal => {
        const { $metadata } = await client.send(new PutObjectCommand({
          Bucket: bucket, Key: key, Body: bytes, IfNoneMatch: '*', ContentType: contentType, Metadata: metadata
        }), { abortSignal });
        if ($metadata.httpStatusCode !== 200 && $metadata.httpStatusCode !== 201) throw new Error(`R2 PUT ${key} returned HTTP ${$metadata.httpStatusCode}`);
      });
    }
  };
}

/** Live-bucket callers receive exactly the three read operations. */
export function createR2ReadOnlyStore(config: R2StoreConfig): ArchiveReadStore {
  const { get, head, list } = createR2ArchiveStore(config);
  return { get, head, list };
}
