import { createHmac } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { sha256Hex, type ArchiveReadStore, type ArchiveWriteStore } from './storage.js';

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const MAX_LIST_PAGES = 1000;
const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

const PERMANENT_NETWORK_CODES = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_INVALID_URL'
]);

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ERR_STREAM_PREMATURE_CLOSE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_ABORTED'
]);

class NonRetryableR2Error extends Error {}

function isPermanentNetworkCode(code: string): boolean {
  return (
    PERMANENT_NETWORK_CODES.has(code)
    || code.startsWith('ERR_TLS_')
    || code.startsWith('ERR_SSL_')
    || code.startsWith('UND_ERR_INVALID_')
  );
}

function isTransientNetworkError(error: unknown): boolean {
  if (error instanceof NonRetryableR2Error || error instanceof RangeError) return false;
  if (!error || typeof error !== 'object') return false;

  let sawTransient = false;
  let cur: unknown = error;
  for (let depth = 0; depth < 5 && cur && typeof cur === 'object'; depth++) {
    const item = cur as { name?: unknown; code?: unknown; cause?: unknown };
    if (item.name === 'PreconditionFailed' || cur instanceof NonRetryableR2Error || cur instanceof RangeError) {
      return false;
    }
    if (typeof item.code === 'string') {
      if (isPermanentNetworkCode(item.code)) return false;
      if (TRANSIENT_NETWORK_CODES.has(item.code)) sawTransient = true;
    }
    if (item.name === 'TimeoutError') sawTransient = true;
    cur = item.cause;
  }
  if (sawTransient) return true;

  const top = error as { name?: unknown; message?: unknown };
  return (
    top.name === 'TypeError'
    && typeof top.message === 'string'
    && (top.message.toLowerCase().includes('fetch') || top.message.toLowerCase().includes('terminated'))
  );
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeObjectPath(bucket: string, key?: string): string {
  const bucketSeg = encodeRfc3986(bucket);
  if (!key) return `/${bucketSeg}`;
  const keyPath = key.split('/').map(encodeRfc3986).join('/');
  return `/${bucketSeg}/${keyPath}`;
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function formatAmzDates(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

function unescapeXml(value: string): string {
  return value.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|lt|gt|quot|apos|amp);/g, (full, dec: string | undefined, hex: string | undefined) => {
    if (dec !== undefined) {
      const cp = Number.parseInt(dec, 10);
      return Number.isSafeInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    if (hex !== undefined) {
      const cp = Number.parseInt(hex, 16);
      return Number.isSafeInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    if (full === '&lt;') return '<';
    if (full === '&gt;') return '>';
    if (full === '&quot;') return '"';
    if (full === '&apos;') return "'";
    return '&';
  });
}

function stripEtagQuotes(etag: string | null): string {
  if (!etag) return '';
  return etag.replace(/^W\//, '').replace(/^"+|"+$/g, '');
}

async function readBoundedResponseBytes(
  res: Response,
  maxBytes: number | undefined,
  key: string,
  attemptSignal: AbortSignal
): Promise<Uint8Array> {
  const contentLengthHeader = res.headers.get('content-length');
  let declaredLength: number | undefined;
  if (contentLengthHeader !== null) {
    if (!/^\d+$/.test(contentLengthHeader)) {
      await res.body?.cancel();
      throw new NonRetryableR2Error(`R2 GET ${key} invalid Content-Length: ${contentLengthHeader}`);
    }
    const parsed = Number(contentLengthHeader);
    if (!Number.isSafeInteger(parsed)) {
      await res.body?.cancel();
      throw new NonRetryableR2Error(`R2 GET ${key} Content-Length exceeds safe integer: ${contentLengthHeader}`);
    }
    declaredLength = parsed;
    if (maxBytes !== undefined && declaredLength > maxBytes) {
      await res.body?.cancel();
      throw new NonRetryableR2Error(`R2 object exceeds maxBytes (${declaredLength} > ${maxBytes}): ${key}`);
    }
  }
  if (!res.body) {
    attemptSignal.throwIfAborted();
    if (declaredLength !== undefined && declaredLength !== 0) {
      throw new TransientHttpError(`R2 response body truncated for ${key}: expected ${declaredLength} bytes, got 0`);
    }
    return new Uint8Array(0);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const onAbort = () => {
    void reader.cancel(attemptSignal.reason).catch(() => {});
  };
  if (attemptSignal.aborted) {
    onAbort();
    reader.releaseLock();
    attemptSignal.throwIfAborted();
  }
  attemptSignal.addEventListener('abort', onAbort, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      attemptSignal.throwIfAborted();
      if (done) break;
      total += value.byteLength;
      if (maxBytes !== undefined && total > maxBytes) {
        await reader.cancel();
        throw new NonRetryableR2Error(`R2 object stream exceeds maxBytes (${total} > ${maxBytes}): ${key}`);
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    attemptSignal.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
  if (declaredLength !== undefined && total !== declaredLength) {
    throw new TransientHttpError(`R2 response body truncated for ${key}: expected ${declaredLength} bytes, got ${total}`);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function parseListObjectsV2Xml(xml: string): {
  items: { key: string; size?: number; lastModified?: Date }[];
  isTruncated: boolean;
  nextContinuationToken?: string;
} {
  if (/<Error[\s>]/.test(xml)) {
    const codeMatch = /<Code>([\s\S]*?)<\/Code>/.exec(xml);
    const code = codeMatch ? unescapeXml(codeMatch[1]!).trim() : 'UnknownError';
    if (['InternalError', 'SlowDown', 'ServiceUnavailable', 'RequestTimeout'].includes(code)) {
      throw new TransientHttpError(`R2 ListObjectsV2 returned transient XML error: ${code}`);
    }
    throw new NonRetryableR2Error(`R2 ListObjectsV2 returned XML error: ${code}`);
  }
  if (!/<ListBucketResult[\s>]/.test(xml) || !xml.includes('</ListBucketResult>')) {
    throw new TransientHttpError('R2 ListObjectsV2 returned incomplete or non-ListBucketResult XML');
  }
  const items: { key: string; size?: number; lastModified?: Date }[] = [];
  const contentsRe = /<Contents>([\s\S]*?)<\/Contents>/g;
  let match: RegExpExecArray | null;
  while ((match = contentsRe.exec(xml)) !== null) {
    const block = match[1]!;
    const keyMatch = /<Key>([\s\S]*?)<\/Key>/.exec(block);
    if (!keyMatch) continue;
    const sizeMatch = /<Size>(\d+)<\/Size>/.exec(block);
    const modMatch = /<LastModified>([\s\S]*?)<\/LastModified>/.exec(block);
    items.push({
      key: unescapeXml(keyMatch[1]!),
      ...(sizeMatch ? { size: Number(sizeMatch[1]) } : {}),
      ...(modMatch ? { lastModified: new Date(unescapeXml(modMatch[1]!)) } : {})
    });
  }
  const isTruncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
  const tokenMatch = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml);
  if (isTruncated && !tokenMatch) {
    throw new NonRetryableR2Error('R2 ListObjectsV2 response truncated without NextContinuationToken');
  }
  return {
    items,
    isTruncated,
    ...(isTruncated && tokenMatch ? { nextContinuationToken: unescapeXml(tokenMatch[1]!) } : {})
  };
}

interface R2StoreConfig {
  readonly accountId: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly endpoint?: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
  readonly maxAttempts?: number;
  readonly retryBaseDelayMs?: number;
  readonly attemptTimeoutMs?: number;
}

/** Zero-dependency Cloudflare R2 S3-compatible store (append-only, no delete method). */
export function createR2ArchiveStore(config: R2StoreConfig): ArchiveWriteStore {
  const {
    accountId, bucket, accessKeyId, secretAccessKey,
    endpoint = `https://${accountId}.r2.cloudflarestorage.com`,
    fetchImpl = fetch,
    now = () => new Date(),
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

  const baseUrl = new URL(endpoint);
  const host = baseUrl.host;

  async function signedRequest(
    method: 'GET' | 'HEAD' | 'PUT',
    key: string | undefined,
    query: Readonly<Record<string, string>>,
    extraHeaders: Readonly<Record<string, string>>,
    body: Uint8Array | undefined,
    signal?: AbortSignal
  ): Promise<Response> {
    const canonicalUri = encodeObjectPath(bucket, key);
    const sortedQuery = Object.entries(query)
      .sort(([aKey, aVal], [bKey, bVal]) => aKey < bKey ? -1 : aKey > bKey ? 1 : aVal < bVal ? -1 : aVal > bVal ? 1 : 0)
      .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
      .join('&');

    const payloadHash = body && body.byteLength > 0 ? sha256Hex(body) : EMPTY_SHA256;
    const { amzDate, dateStamp } = formatAmzDates(now());

    const headersLower: Record<string, string> = {
      host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate
    };
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (/[\r\n\0]/.test(v)) throw new NonRetryableR2Error(`Invalid control character in header value for ${k}`);
      headersLower[k.toLowerCase()] = v.trim().replace(/\s+/g, ' ');
    }

    const signedHeaderKeys = Object.keys(headersLower).sort();
    const canonicalHeaders = signedHeaderKeys.map(k => `${k}:${headersLower[k]}\n`).join('');
    const signedHeaders = signedHeaderKeys.join(';');
    const canonicalRequest = `${method}\n${canonicalUri}\n${sortedQuery}\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;

    const credentialScope = `${dateStamp}/auto/s3/aws4_request`;
    const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${sha256Hex(Buffer.from(canonicalRequest, 'utf8'))}`;

    const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, 'auto');
    const kService = hmacSha256(kRegion, 's3');
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

    const reqHeaders = new Headers();
    for (const k of signedHeaderKeys) {
      if (k !== 'host') reqHeaders.set(k, headersLower[k]!);
    }
    reqHeaders.set('accept-encoding', 'identity');
    reqHeaders.set(
      'authorization',
      `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
    );

    const url = `${baseUrl.origin}${canonicalUri}${sortedQuery ? `?${sortedQuery}` : ''}`;
    return fetchImpl(url, {
      method,
      headers: reqHeaders,
      ...(body ? { body: Buffer.from(body) } : {}),
      signal
    });
  }

  async function withTransientRetry<T>(signal: AbortSignal | undefined, fn: (attemptSignal: AbortSignal) => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      signal?.throwIfAborted();
      const timeoutSignal = AbortSignal.timeout(attemptTimeoutMs);
      const attemptSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
      try {
        return await fn(attemptSignal);
      } catch (error) {
        signal?.throwIfAborted();
        lastError = error;
        const retryable = error instanceof TransientHttpError || isTransientNetworkError(error);
        if (!retryable || attempt === maxAttempts) {
          throw error instanceof TransientHttpError ? new Error(error.message) : error;
        }
        const backoff = Math.min(30_000, retryBaseDelayMs * (2 ** (attempt - 1)));
        const jittered = Math.round(backoff * (0.75 + Math.random() * 0.5));
        if (jittered > 0) await delay(jittered, undefined, { signal });
      }
    }
    throw lastError;
  }

  return {
    async get(key, range, maxBytes, signal) {
      const headers: Record<string, string> = {};
      if (range) {
        const end = range.offset + range.length - 1;
        if (
          !Number.isSafeInteger(range.offset)
          || !Number.isSafeInteger(range.length)
          || !Number.isSafeInteger(end)
          || range.offset < 0
          || range.length <= 0
        ) {
          throw new RangeError(`Invalid byte range for ${key}`);
        }
        headers['range'] = `bytes=${range.offset}-${end}`;
      }
      return withTransientRetry(signal, async attemptSignal => {
        const res = await signedRequest('GET', key, {}, headers, undefined, attemptSignal);
        if (res.status === 404) {
          await res.body?.cancel();
          return null;
        }
        if (TRANSIENT_HTTP_STATUSES.has(res.status)) {
          await res.body?.cancel();
          throw new TransientHttpError(`R2 GET ${key} failed with HTTP ${res.status}`);
        }
        if (range) {
          if (res.status !== 206) {
            await res.body?.cancel();
            throw new NonRetryableR2Error(`R2 range GET ${key} expected HTTP 206, got ${res.status}`);
          }
          const contentRange = res.headers.get('content-range');
          if (contentRange && !contentRange.startsWith(`bytes ${range.offset}-`)) {
            await res.body?.cancel();
            throw new NonRetryableR2Error(`R2 range GET ${key} Content-Range mismatch: ${contentRange}`);
          }
        } else if (res.status !== 200) {
          await res.body?.cancel();
          throw new NonRetryableR2Error(`R2 GET ${key} failed with HTTP ${res.status}`);
        }
        const bytes = await readBoundedResponseBytes(res, maxBytes, key, attemptSignal);
        if (range && bytes.byteLength !== range.length) {
          throw new TransientHttpError(`R2 range GET ${key} returned ${bytes.byteLength} bytes, expected ${range.length}`);
        }
        return { bytes, etag: stripEtagQuotes(res.headers.get('etag')) };
      });
    },

    async head(key, signal) {
      return withTransientRetry(signal, async attemptSignal => {
        const res = await signedRequest('HEAD', key, {}, {}, undefined, attemptSignal);
        if (res.status === 404) {
          await res.body?.cancel();
          return null;
        }
        if (TRANSIENT_HTTP_STATUSES.has(res.status)) {
          await res.body?.cancel();
          throw new TransientHttpError(`R2 HEAD ${key} failed with HTTP ${res.status}`);
        }
        if (res.status !== 200) {
          await res.body?.cancel();
          throw new NonRetryableR2Error(`R2 HEAD ${key} failed with HTTP ${res.status}`);
        }
        await res.body?.cancel();
        const rawLength = res.headers.get('content-length');
        let size = -1;
        if (rawLength !== null) {
          if (!/^\d+$/.test(rawLength)) {
            throw new NonRetryableR2Error(`R2 HEAD ${key} invalid Content-Length: ${rawLength}`);
          }
          size = Number(rawLength);
          if (!Number.isSafeInteger(size)) {
            throw new NonRetryableR2Error(`R2 HEAD ${key} Content-Length exceeds safe integer: ${rawLength}`);
          }
        }
        const metadata: Record<string, string> = {};
        res.headers.forEach((value, name) => {
          if (name.toLowerCase().startsWith('x-amz-meta-')) {
            metadata[name.toLowerCase().slice('x-amz-meta-'.length)] = value;
          }
        });
        return { size, etag: stripEtagQuotes(res.headers.get('etag')), metadata };
      });
    },

    async list(prefix, signal) {
      const all: { key: string; size?: number; lastModified?: Date }[] = [];
      const seenTokens = new Set<string>();
      let continuationToken: string | undefined;
      for (let page = 0; page < MAX_LIST_PAGES; page++) {
        const query: Record<string, string> = { 'list-type': '2', prefix };
        if (continuationToken) query['continuation-token'] = continuationToken;
        const parsed = await withTransientRetry(signal, async attemptSignal => {
          const res = await signedRequest('GET', undefined, query, {}, undefined, attemptSignal);
          if (TRANSIENT_HTTP_STATUSES.has(res.status)) {
            await res.body?.cancel();
            throw new TransientHttpError(`R2 LIST ${prefix} failed with HTTP ${res.status}`);
          }
          if (res.status !== 200) {
            await res.body?.cancel();
            throw new NonRetryableR2Error(`R2 LIST ${prefix} failed with HTTP ${res.status}`);
          }
          const xmlBytes = await readBoundedResponseBytes(res, 16 * 1024 * 1024, `list:${prefix}`, attemptSignal);
          return parseListObjectsV2Xml(Buffer.from(xmlBytes).toString('utf8'));
        });
        all.push(...parsed.items);
        if (!parsed.isTruncated) return all;
        const nextToken = parsed.nextContinuationToken;
        if (!nextToken || seenTokens.has(nextToken)) {
          throw new NonRetryableR2Error(`R2 LIST ${prefix} returned empty or repeated NextContinuationToken`);
        }
        seenTokens.add(nextToken);
        continuationToken = nextToken;
      }
      throw new Error(`R2 LIST ${prefix} exceeded ${MAX_LIST_PAGES} pages without completing`);
    },

    async put(key, bytes, condition, contentType = 'application/octet-stream', metadata) {
      if (condition.ifNoneMatch !== '*') {
        throw new Error('Archive store only supports immutable If-None-Match: "*" writes');
      }
      const headers: Record<string, string> = {
        'content-type': contentType,
        'if-none-match': '*'
      };
      if (metadata) {
        for (const [k, v] of Object.entries(metadata)) {
          if (!/^[a-z0-9_-]+$/i.test(k)) {
            throw new Error(`Invalid R2 metadata key: ${k}`);
          }
          if (/[\r\n\0]/.test(v)) {
            throw new Error(`Invalid R2 metadata value for ${k}`);
          }
          headers[`x-amz-meta-${k.toLowerCase()}`] = v;
        }
      }
      await withTransientRetry(condition.signal, async attemptSignal => {
        const res = await signedRequest('PUT', key, {}, headers, bytes, attemptSignal);
        await res.body?.cancel();
        if (res.status === 412) {
          const err = new Error(`PreconditionFailed: ${key}`) as Error & { name: string; $metadata: { httpStatusCode: number } };
          err.name = 'PreconditionFailed';
          err.$metadata = { httpStatusCode: 412 };
          throw err;
        }
        if (TRANSIENT_HTTP_STATUSES.has(res.status)) {
          throw new TransientHttpError(`R2 PUT ${key} failed with HTTP ${res.status}`);
        }
        if (res.status !== 200 && res.status !== 201) {
          throw new NonRetryableR2Error(`R2 PUT ${key} failed with HTTP ${res.status}`);
        }
      });
    }
  };
}

class TransientHttpError extends Error {}

/** Read-only view of an R2 bucket (omits `put` so live serving buckets cannot be written). */
export function createR2ReadOnlyStore(config: R2StoreConfig): ArchiveReadStore {
  const store = createR2ArchiveStore(config);
  return {
    get: store.get.bind(store),
    head: store.head.bind(store),
    list: store.list.bind(store)
  };
}
