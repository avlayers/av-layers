import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { addAbortSignal, Readable } from 'node:stream';
import { DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import pRetry, { type RetryContext } from 'p-retry';
import { BUILD_BUDGETS } from './capacity.js';
import type { BuildPlan } from './parallel.js';
import { pinnedSourcePrefix } from './source.js';
import { getProduct } from '@av/contracts/models';
import { readBoundedBody } from './http-body.js';
import { retriable } from './retriable.js';

const R2_BODY_TIMEOUT_MS = 30_000;
// R2 processes DeleteObjects keys internally; 100-key batches stay well under the 30 s request/socket timeout.
const R2_DELETE_BATCH_SIZE = 100;
/**
 * Every R2 call retries here with SDK retries off: R2 503/429 bursts outlast sub-second backoff, and the
 * SDK's shared retry quota and unabortable sleeps fail or stall calls in a sustained burst.
 * Jittered 1, 2, 4, 8, 16, 30, 30 s waits span 91-182 s, so a minutes-long R2 error spell does not cost a build;
 * attempts, request timeouts and the caller's signal bound the call. Each retry logs one `r2-retry` line.
 */
const R2_BACKOFF = { retries: 7, minTimeout: 1_000, factor: 2, maxTimeout: 30_000, randomize: true } as const;

function loggedRetry(operation: string, key: string, retryable: (error: unknown) => boolean) {
  return ({ error, attemptNumber, retriesLeft }: RetryContext): boolean => {
    const retry = retryable(error);
    if (retry && retriesLeft > 0) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      console.warn(JSON.stringify({ event: 'r2-retry', operation, key, attempt: attemptNumber, status, error: error.message.slice(0, 200) }));
    }
    return retry;
  };
}
const MAX_SHARD_TTL_SECONDS = Math.ceil(BUILD_BUDGETS.elapsedMs / 1000);

/** SDK retries stop at response headers; a fresh GET must replace an interrupted body. */
function retryableBodyError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError'
    || ['ECONNRESET', 'ETIMEDOUT', 'ERR_STREAM_PREMATURE_CLOSE'].includes((error as NodeJS.ErrnoException).code ?? ''));
}

function retryableRequestError(error: unknown, depth = 0, includeBody = false): boolean {
  if (!error || typeof error !== 'object' || depth > 10) return false;
  const value = error as { name?: string; code?: string; $metadata?: { httpStatusCode?: number; clockSkewCorrected?: boolean }; $retryable?: unknown; cause?: unknown };
  const status = value.$metadata?.httpStatusCode;
  // The SDK corrected its clock offset from this response; the next signed request can succeed.
  if (value.$metadata?.clockSkewCorrected) return true;
  if (status === 403 || status === 404 || status === 412) return false;
  if (value.name === 'AbortError') return includeBody && retryableRequestError(value.cause, depth + 1, includeBody);
  return (includeBody && retryableBodyError(error)) || status === 429 || [500, 502, 503, 504].includes(status ?? 0) || value.$retryable !== undefined
    || ['TimeoutError', 'RequestTimeout', 'RequestTimeoutException', 'SlowDown', 'Throttling', 'ThrottlingException', 'TooManyRequestsException', 'RequestThrottled', 'RequestThrottledException', 'RequestLimitExceeded', 'PriorRequestNotComplete', 'BandwidthLimitExceeded'].includes(value.name ?? '')
    || ['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN'].includes(value.code ?? '')
    || retryableRequestError(value.cause, depth + 1, includeBody);
}

/** Classify exhausted transport failures for checkpointed preparation retries. */
export function isTransientStorageError(error: unknown): boolean {
  return retryableRequestError(error, 0, true);
}

/** Yields `body` until `maximum` bytes, a 30 s timeout or `signal`; destroys it on every exit. */
async function* boundedChunks(body: Readable, maximum: number, key: string, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  if (signal) addAbortSignal(signal, body);
  const timer = setTimeout(() => body.destroy(Object.assign(new Error('R2 response body timed out'), { name: 'TimeoutError' })), R2_BODY_TIMEOUT_MS);
  let length = 0;
  try {
    for await (const chunk of body as AsyncIterable<Uint8Array>) {
      signal?.throwIfAborted();
      length += chunk.byteLength;
      if (length > maximum) throw new Error(`Object exceeds read byte budget: ${key}`);
      yield chunk;
    }
    signal?.throwIfAborted();
  } finally { clearTimeout(timer); body.destroy(); }
}

interface ObjectReadIdentity { etag: string; bytes: number }
type ListedObject = { key: string; lastModified: Date; size?: number; etag?: string };

export interface ObjectStorage {
  get(key: string, range?: { offset: number; length: number }, maxBytes?: number, signal?: AbortSignal, onRetry?: () => void, identity?: ObjectReadIdentity): Promise<{ bytes: Uint8Array; etag: string } | null>;
  head(key: string, signal?: AbortSignal): Promise<{ size: number; etag: string; metadata?: Record<string, string>; computedSha256?: string } | null>;
  /** Resolves to the stored object's ETag when the store returns one. `condition.signal` aborts the request and its retries; an aborted PUT may still have committed. */
  put(key: string, bytes: Uint8Array, condition: { ifMatch?: string; ifNoneMatch?: '*'; signal?: AbortSignal }, contentType?: string, contentMd5?: string, metadata?: Record<string, string>): Promise<string | void>;
  list(prefix: string, signal?: AbortSignal): Promise<ListedObject[]>;
  /** Each build prefix must be complete within one batch. */
  listBuilds?(prefix: string, signal?: AbortSignal): AsyncIterable<ListedObject[]>;
  delete(keys: string[], signal?: AbortSignal): Promise<void>;
}

export function r2ClientOptions(env: NodeJS.ProcessEnv = process.env): NonNullable<ConstructorParameters<typeof S3Client>[0]> {
  const { CLOUDFLARE_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_SESSION_TOKEN } = env;
  if (!CLOUDFLARE_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) throw new Error('CLOUDFLARE_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY are required');
  return {
    region: 'auto',
    maxAttempts: 1,
    requestHandler: { connectionTimeout: 10_000, requestTimeout: 30_000, socketTimeout: 30_000 },
    endpoint: `https://${CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY, ...(R2_SESSION_TOKEN ? { sessionToken: R2_SESSION_TOKEN } : {}) },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED'
  };
}

type ShardPlan = Pick<BuildPlan, 'model' | 'buildId' | 'createdAt' | 'deadlineAt' | 'cycle' | 'sourcePin'>;
type ShardCredential = { accessKeyId: string; secretAccessKey: string; sessionToken: string };
type ShardCredentials = { read: ShardCredential; write: ShardCredential };

export async function assertBuildBucketLock(env: NodeJS.ProcessEnv, plan: ShardPlan, fetchImpl: typeof fetch = fetch): Promise<void> {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token, R2_BUCKET: bucket } = env;
  if (!account || !token || !bucket) throw new Error('R2 bucket lock account, bucket and API token are required');
  const deadline = shardDeadline(plan), signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/r2/buckets/${encodeURIComponent(bucket)}/lock`;
  // Any fetch rejection (per-attempt timeouts included), 429 and 5xx retry until the plan deadline; the body read does not.
  const transient = new WeakSet<object>();
  const { response, attempt } = await pRetry(async () => {
    const attempt = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    let response: Response;
    try { response = await fetchImpl(url, { headers: { authorization: `Bearer ${token}` }, signal: attempt }); }
    catch (error) { const wrapped = retriable(error) as Error; transient.add(wrapped); throw wrapped; }
    if (response.ok) return { response, attempt };
    void response.body?.cancel().catch(() => {});
    const error = new Error(`R2 bucket lock request failed: ${response.status}`);
    if (response.status === 429 || response.status >= 500) transient.add(error);
    throw error;
  }, { retries: 4, minTimeout: 1_000, factor: 2, maxTimeout: 8_000, randomize: true, signal, shouldRetry: ({ error }) => transient.has(error) });
  const body = JSON.parse((await readBoundedBody(response, 256 * 1024, () => new Error('R2 bucket lock response exceeds byte budget or is empty'), attempt)).toString('utf8')) as { success?: unknown; result?: { rules?: unknown } };
  const prefix = `builds/${plan.model}/${plan.buildId}/`;
  const rules = body?.result?.rules;
  const protectedBuild = body?.success === true && Array.isArray(rules) && rules.some((rule: unknown) => {
    if (!rule || typeof rule !== 'object') return false;
    const value = rule as { enabled?: unknown; prefix?: unknown; condition?: { type?: unknown; maxAgeSeconds?: unknown; date?: unknown } };
    const rulePrefix = value.prefix === undefined ? '' : value.prefix;
    if (value.enabled !== true || typeof rulePrefix !== 'string' || !prefix.startsWith(rulePrefix) || !value.condition || typeof value.condition !== 'object') return false;
    const condition = value.condition;
    return condition.type === 'Indefinite'
      || (condition.type === 'Age' && typeof condition.maxAgeSeconds === 'number' && Number.isFinite(condition.maxAgeSeconds) && condition.maxAgeSeconds >= MAX_SHARD_TTL_SECONDS)
      || (condition.type === 'Date' && typeof condition.date === 'string' && Date.parse(condition.date) >= deadline);
  });
  signal.throwIfAborted();
  if (Date.now() >= deadline || !protectedBuild) throw new Error('R2 bucket lock does not protect the build through shard credential expiry');
}

function shardDeadline(plan: ShardPlan): number {
  if (!/^[a-z0-9-]+$/.test(plan.model) || !/^\d{8}T\d{6}Z-[a-f0-9-]{36}$/.test(plan.buildId)) throw new Error('Invalid shard build identity');
  const deadline = Date.parse(plan.deadlineAt);
  if (!Number.isFinite(deadline) || Math.floor(deadline / 1000) <= Math.floor(Date.now() / 1000)) throw new Error('Forecast plan deadline expired or invalid');
  return deadline;
}

function shardContext(env: NodeJS.ProcessEnv, plan: ShardPlan) {
  const bucket = env.R2_BUCKET, hex = env.FORECAST_SHARD_CREDENTIAL_KEY;
  if (!bucket) throw new Error('R2_BUCKET is required');
  if (!hex || !/^[a-f0-9]{64}$/i.test(hex)) throw new Error('FORECAST_SHARD_CREDENTIAL_KEY must be 32 bytes encoded as hex');
  const deadline = shardDeadline(plan);
  const source = plan.sourcePin, product = source && getProduct(plan.model);
  if (source && !product) throw new Error('Pinned upstream receipt requires a configured model');
  const sourcePrefix = source && pinnedSourcePrefix(product!, plan.cycle, source.key);
  const identity = [bucket, plan.model, plan.buildId, plan.deadlineAt, ...(source ? [source.key, source.bytes, source.sha256] : [])];
  return { bucket, key: Buffer.from(hex, 'hex'), aad: Buffer.from(JSON.stringify(identity)), deadline, sourcePrefix };
}

export function sealShardCredentials(env: NodeJS.ProcessEnv, plan: ShardPlan): string {
  const { CLOUDFLARE_ACCOUNT_ID: account, R2_BUCKET: bucket, R2_ACCESS_KEY_ID: access, R2_SECRET_ACCESS_KEY: secret } = env;
  if (!account || !bucket || !access || !secret) throw new Error('R2 shard account, bucket and parent credentials are required');
  const context = shardContext(env, plan);
  const now = Math.floor(Date.now() / 1000);
  const exp = Math.min(now + MAX_SHARD_TTL_SECONDS, Math.floor(context.deadline / 1000));
  const prefix = `builds/${plan.model}/${plan.buildId}/`;
  const scoped = (actions: string[], prefixPaths: string[]): ShardCredential => {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const payload = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ bucket, actions,
      paths: { prefixPaths, objectPaths: [] }, sub: account, iss: access, aud: `${account}.r2.cloudflarestorage.com`, iat: now, exp })}`;
    const jwt = `${payload}.${createHmac('sha256', secret).update(payload).digest('base64url')}`;
    return { accessKeyId: access, secretAccessKey: createHash('sha256').update(jwt).digest('hex'), sessionToken: Buffer.from(`jwt/${jwt}`).toString('base64') };
  };
  const readPrefixes = [prefix, 'coverage/', 'terrain/prepared/'];
  if (context.sourcePrefix) readPrefixes.push(context.sourcePrefix);
  const credentials: ShardCredentials = { read: scoped(['GetObject', 'HeadObject'], readPrefixes), write: scoped(['PutObject'], [prefix]) };
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', context.key, iv);
  cipher.setAAD(context.aad);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(credentials), 'utf8'), cipher.final()]);
  const envelope = JSON.stringify({ iv: iv.toString('base64'), ciphertext: ciphertext.toString('base64'), tag: cipher.getAuthTag().toString('base64') });
  if (Buffer.byteLength(envelope) > 16 * 1024) throw new Error('Shard credential envelope exceeds byte budget');
  return envelope;
}

export function r2ShardStorage(env: NodeJS.ProcessEnv, plan: ShardPlan, envelope: Uint8Array): ObjectStorage {
  const context = shardContext(env, plan), account = env.CLOUDFLARE_ACCOUNT_ID;
  if (!account) throw new Error('CLOUDFLARE_ACCOUNT_ID is required');
  if (envelope.byteLength > 16 * 1024) throw new Error('Shard credential envelope exceeds byte budget');
  let credentials: ShardCredentials;
  try {
    const parsed = JSON.parse(Buffer.from(envelope).toString('utf8')) as Record<string, unknown>;
    const decode = (value: unknown, bytes?: number): Buffer => {
      if (typeof value !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw new Error('Invalid encoding');
      const result = Buffer.from(value, 'base64');
      if (!result.length || (bytes !== undefined && result.length !== bytes)) throw new Error('Invalid length');
      return result;
    };
    const decipher = createDecipheriv('aes-256-gcm', context.key, decode(parsed.iv, 12));
    decipher.setAAD(context.aad); decipher.setAuthTag(decode(parsed.tag, 16));
    credentials = JSON.parse(Buffer.concat([decipher.update(decode(parsed.ciphertext)), decipher.final()]).toString('utf8')) as ShardCredentials;
    for (const credential of [credentials.read, credentials.write]) {
      if (!credential || typeof credential.accessKeyId !== 'string' || !credential.accessKeyId || typeof credential.secretAccessKey !== 'string' || !/^[a-f0-9]{64}$/.test(credential.secretAccessKey) || !/^jwt\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(decode(credential.sessionToken).toString('utf8'))) throw new Error('Invalid credential');
    }
  } catch { throw new Error('Invalid or unauthenticated shard credential envelope'); }
  const store = (credential: ShardCredential) => r2Storage({ CLOUDFLARE_ACCOUNT_ID: account, R2_BUCKET: context.bucket,
    R2_ACCESS_KEY_ID: credential.accessKeyId, R2_SECRET_ACCESS_KEY: credential.secretAccessKey, R2_SESSION_TOKEN: credential.sessionToken });
  const readStore = store(credentials.read), writeStore = store(credentials.write);
  return {
    get: (...args) => readStore.get(...args), head: (...args) => readStore.head(...args),
    put: (...args) => writeStore.put(...args),
    async list() { throw new Error('Shard storage cannot list objects'); },
    async delete() { throw new Error('Shard storage cannot delete objects'); }
  };
}

export function r2Storage(env: NodeJS.ProcessEnv = process.env): ObjectStorage {
  const { R2_BUCKET } = env;
  if (!R2_BUCKET) throw new Error('R2_BUCKET is required');
  const client = new S3Client(r2ClientOptions(env));
  /** GET retries in its own loop because a fresh request must replace a failed body. */
  const retried = <T>(operation: string, key: string, request: () => Promise<T>, signal?: AbortSignal): Promise<T> =>
    pRetry(request, { ...R2_BACKOFF, signal, shouldRetry: loggedRetry(operation, key, retryableRequestError) });
  async function* listing(prefix: string, signal: AbortSignal | undefined, budget: { pages: number }, delimiter?: string) {
    const seen = new Set<string>();
    let token: string | undefined;
    do {
      if (budget.pages >= 1000) throw new Error('Object listing exceeds page budget');
      const input = { Bucket: R2_BUCKET, Prefix: prefix, Delimiter: delimiter, ContinuationToken: token };
      const page = await retried('list', prefix, () => client.send(new ListObjectsV2Command(input), { abortSignal: signal }), signal);
      signal?.throwIfAborted();
      budget.pages++;
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
      if (page.IsTruncated && (!token || seen.has(token))) throw new Error('Invalid or repeated listing continuation token');
      if (token) seen.add(token);
      yield page;
    } while (token);
  }
  function listed(contents: Array<{ Key?: string; LastModified?: Date; Size?: number; ETag?: string }>, prefix: string): ListedObject[] {
    return contents.map(object => {
      if (!object.Key || !object.Key.startsWith(prefix) || !object.LastModified || !Number.isFinite(object.LastModified.getTime())) throw new Error('Incomplete object listing');
      if (object.Size !== undefined && (!Number.isSafeInteger(object.Size) || object.Size < 0)) throw new Error('Invalid object listing size');
      return {
        key: object.Key,
        lastModified: object.LastModified,
        ...(object.Size === undefined ? {} : { size: object.Size }),
        ...(object.ETag === undefined ? {} : { etag: object.ETag })
      };
    });
  }
  async function collect(prefix: string, signal: AbortSignal | undefined, budget: { pages: number }): Promise<ListedObject[]> {
    const objects: ListedObject[] = [];
    for await (const page of listing(prefix, signal, budget)) {
      if (objects.length + (page.Contents?.length ?? 0) > 100_000) throw new Error('Object listing exceeds maintenance budget');
      objects.push(...listed(page.Contents ?? [], prefix));
    }
    return objects;
  }
  return {
    async get(key, range, maxBytes = 256 * 1024 * 1024, signal, onRetry, identity) {
      signal?.throwIfAborted();
      if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error('Invalid read budget');
      try {
        const transient = new WeakSet<object>();
        return await pRetry(async attempt => {
          if (attempt > 1) onRetry?.();
          const maximum = Math.min(range?.length ?? maxBytes, maxBytes);
          const command = new GetObjectCommand({ Bucket: R2_BUCKET, Key: key, IfMatch: identity?.etag,
            Range: range ? `bytes=${range.offset}-${range.offset + range.length - 1}` : undefined });
          command.middlewareStack.add(next => async args => {
            const result = await next(args);
            const response = result.response as { statusCode?: number; headers?: Record<string, string>; body?: unknown };
            if ((response.statusCode ?? 0) >= 400) {
              const body = response.body, status = response.statusCode!;
              if ([403, 404, 429, 500, 502, 503, 504].includes(status)) {
                if (body instanceof Readable) body.destroy();
                throw Object.assign(new Error(`R2 returned HTTP ${status}`), { $metadata: { httpStatusCode: status } });
              }
              if (body instanceof Uint8Array && body.byteLength > maximum) throw new Error(`Object exceeds read byte budget: ${key}`);
              if (body !== undefined && !(body instanceof Uint8Array) && !(body instanceof Readable)) throw new Error(`Incomplete response for ${key}`);
              if (!(body instanceof Readable)) return result;
              const declared = Number(Object.entries(response.headers ?? {}).find(([name]) => name.toLowerCase() === 'content-length')?.[1]);
              if (Number.isFinite(declared) && declared > maximum) { body.destroy(); throw new Error(`Object exceeds read byte budget: ${key}`); }
              response.body = Readable.from(boundedChunks(body, maximum, key, signal));
            }
            return result;
          }, { step: 'deserialize', priority: 'low', name: 'boundedR2ErrorBody' });
          let result;
          try { result = await client.send(command, { abortSignal: signal }); }
          catch (error) { if (retryableRequestError(error)) transient.add(error as object); throw error; }
          if (!(result.Body instanceof Readable) || !result.ETag) {
            if (result.Body instanceof Readable) result.Body.destroy();
            throw new Error(`Incomplete response for ${key}`);
          }
          if (result.ContentLength === undefined || result.ContentLength > maximum) {
            result.Body.destroy();
            throw new Error(`Object exceeds read byte budget: ${key}`);
          }
          if (identity && (result.ETag !== identity.etag || result.ContentLength !== (range?.length ?? identity.bytes)
              || (range && result.ContentRange !== `bytes ${range.offset}-${range.offset + range.length - 1}/${identity.bytes}`))) {
            result.Body.destroy();
            throw new Error(`Object changed after admission: ${key}`);
          }
          const chunks: Uint8Array[] = [];
          try { for await (const chunk of boundedChunks(result.Body, maximum, key, signal)) chunks.push(chunk); }
          catch (error) { if (retryableBodyError(error)) transient.add(error as object); throw error; }
          const bytes = Buffer.concat(chunks);
          if (bytes.length !== result.ContentLength) throw new Error(`Incorrect object response length for ${key}`);
          if (range && bytes.length !== range.length) throw new Error(`Incorrect range length for ${key}`);
          return { bytes, etag: result.ETag };
        }, { ...R2_BACKOFF, signal, shouldRetry: loggedRetry('get', key, error => transient.has(error as object)) });
      } catch (error) {
        signal?.throwIfAborted();
        if ((error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode === 404) return null;
        const code = (error as NodeJS.ErrnoException)?.code;
        throw new Error(`R2 GET ${key}${range ? ` (bytes ${range.offset}–${range.offset + range.length - 1})` : ''}: ${error instanceof Error ? error.message : String(error)}${code ? ` [${code}]` : ''}`, { cause: error });
      }
    },
    async head(key, signal) {
      signal?.throwIfAborted();
      try {
        const result = await retried('head', key, () => client.send(new HeadObjectCommand({ Bucket: R2_BUCKET, Key: key }), { abortSignal: signal }), signal);
        if (result.ContentLength === undefined || !result.ETag) throw new Error(`Incomplete response for ${key}`);
        return { size: result.ContentLength, etag: result.ETag, ...(result.Metadata ? { metadata: result.Metadata } : {}) };
      } catch (error) {
        signal?.throwIfAborted();
        if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
        throw error;
      }
    },
    async put(key, bytes, { ifMatch, ifNoneMatch, signal }, contentType, contentMd5, metadata) {
      signal?.throwIfAborted();
      return (await retried('put', key, () => client.send(new PutObjectCommand({ Bucket: R2_BUCKET, Key: key, Body: bytes, IfMatch: ifMatch, IfNoneMatch: ifNoneMatch, ContentType: contentType, ContentMD5: contentMd5, Metadata: metadata }), { abortSignal: signal }), signal)).ETag;
    },
    list: (prefix, signal) => collect(prefix, signal, { pages: 0 }),
    async *listBuilds(prefix, signal) {
      const budget = { pages: 0 }, seen = new Set<string>();
      for await (const page of listing(prefix, signal, budget, '/')) {
        if ((page.Contents?.length ?? 0) + (page.CommonPrefixes?.length ?? 0) > 1000) throw new Error('Object listing exceeds page size');
        if (page.Contents?.length) {
          const direct = listed(page.Contents, prefix);
          if (direct.some(object => object.key.slice(prefix.length).includes('/'))) throw new Error('Nested object in build prefix listing');
          yield direct;
        }
        for (const item of page.CommonPrefixes ?? []) {
          const child = item.Prefix;
          if (!child?.startsWith(prefix) || !child.endsWith('/') || !child.slice(prefix.length, -1) || child.slice(prefix.length, -1).includes('/') || seen.has(child)) throw new Error('Invalid or repeated build prefix');
          if (seen.size >= 100_000) throw new Error('Build listing exceeds maintenance budget');
          seen.add(child);
          yield await collect(child, signal, budget);
        }
      }
    },
    async delete(keys, signal) {
      signal?.throwIfAborted();
      for (let i = 0; i < keys.length; i += R2_DELETE_BATCH_SIZE) {
        signal?.throwIfAborted();
        const Delete = { Objects: keys.slice(i, i + R2_DELETE_BATCH_SIZE).map(Key => ({ Key })), Quiet: true };
        const result = await retried('delete', Delete.Objects[0]!.Key, () => client.send(new DeleteObjectsCommand({ Bucket: R2_BUCKET, Delete }), { abortSignal: signal }), signal);
        if (result.Errors?.length) throw new Error(`Object deletion failed: ${JSON.stringify(result.Errors)}`);
      }
    }
  };
}
