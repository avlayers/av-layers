import { createCipheriv, createHash, createHmac } from 'node:crypto';
import { Readable } from 'node:stream';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertBuildBucketLock, r2ClientOptions, r2ShardStorage, r2Storage, sealShardCredentials } from './storage';
import { writeImmutable } from './immutable-upload';
import { BUILD_BUDGETS } from './capacity';
import { getProduct } from '@av/contracts/models';
import { privateUpstreamPrefix, sourceCycleParts, sourceModelId } from './source.js';

const env = { CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef', R2_ACCESS_KEY_ID: 'access', R2_SECRET_ACCESS_KEY: 'secret' };
const plan = { model: 'gfs' as const, buildId: '20261104T190000Z-00000000-0000-4000-8000-000000000000', cycle: '2026-11-04T18:00:00.000Z',
  createdAt: '2026-11-04T19:00:00.000Z', deadlineAt: '2026-11-04T19:50:00.000Z' };
const issuer = { ...env, R2_BUCKET: 'bucket', FORECAST_SHARD_CREDENTIAL_KEY: 'ab'.repeat(32) };
const shard = { CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID, R2_BUCKET: 'bucket', FORECAST_SHARD_CREDENTIAL_KEY: issuer.FORECAST_SHARD_CREDENTIAL_KEY };
const NOW = Date.parse('2026-11-04T19:10:00.000Z');
const makeStore = (value: typeof plan) => r2ShardStorage(shard, value, Buffer.from(sealShardCredentials(issuer, value)));
const store = () => r2Storage({ ...env, R2_BUCKET: 'test' });
const send = () => vi.spyOn(S3Client.prototype, 'send');
const clock = () => vi.spyOn(Date, 'now').mockReturnValue(NOW);
const status = (message: string, code: number, extra = {}) => Object.assign(new Error(message), { $metadata: { httpStatusCode: code, ...extra } });
const coded = (message: string, code: string) => Object.assign(new Error(message), { code });
const failingBody = (code = 'ECONNRESET') => Readable.from((async function* () { yield Uint8Array.of(99); throw coded('aborted', code); })());
const okBody = (bytes = Uint8Array.of(1, 2)) => ({ ContentLength: bytes.length, ETag: 'etag', Body: Readable.from([bytes]) }) as never;
const clientOf = (spy: ReturnType<typeof send>, index = 0) => spy.mock.contexts[index] as S3Client;
const jwtOf = async (spy: ReturnType<typeof send>, index = 0) =>
  Buffer.from((await clientOf(spy, index).config.credentials()).sessionToken!, 'base64').toString().slice(4);
const jwtPayload = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString());
/** Replaces the SDK request handler so the real middleware stack runs against scripted HTTP responses. */
function handled(handle: () => Promise<unknown>) {
  const original = S3Client.prototype.send;
  return send().mockImplementation(function (this: S3Client, command, options) {
    this.config.requestHandler = { handle } as typeof this.config.requestHandler;
    return Reflect.apply(original, this, [command, options]) as never;
  } as typeof S3Client.prototype.send);
}
async function withBackoff<T>(start: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
  let settled = false;
  const pending = start().then(value => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }));
  void pending.then(() => { settled = true; }, () => { settled = true; });
  // SDK setup timers and the faked backoff have to run on alternate turns.
  for (let step = 0; step < 800 && !settled; step++) {
    await vi.advanceTimersByTimeAsync(250);
    if (!settled) await new Promise(resolve => { setImmediate(resolve); });
  }
  if (!settled) throw new Error('storage operation did not settle during backoff');
  const result = await pending;
  if (!result.ok) throw result.error;
  return result.value;
}
afterEach(() => { vi.useRealTimers(); });

it('uses S3 If-Match and validates the pinned object length and range response', async () => {
  const input = { etag: '"aa"', bytes: 17 }, key = 'upstream/test/20261105/00/data.grib2', range = { offset: 5, length: 3 };
  const reply = (total: number) =>
    ({ ETag: input.etag, ContentLength: 3, ContentRange: `bytes 5-7/${total}`, Body: Readable.from([Uint8Array.of(5, 6, 7)]) }) as never;
  const spy = send().mockImplementation(async command => {
    expect(command).toBeInstanceOf(GetObjectCommand);
    expect((command as GetObjectCommand).input).toMatchObject({ Key: key, IfMatch: input.etag, Range: 'bytes=5-7' });
    return reply(17);
  });
  const bucket = r2Storage({ ...env, R2_BUCKET: 'bucket' }), get = () => bucket.get(key, range, 3, undefined, undefined, input);
  await expect(get()).resolves.toMatchObject({ etag: input.etag, bytes: Buffer.from([5, 6, 7]) });
  spy.mockResolvedValueOnce(reply(18));
  await expect(get()).rejects.toThrow('Object changed after admission');
  spy.mockRejectedValueOnce(status('Precondition failed', 412));
  await expect(get()).rejects.toThrow('Precondition failed');
  expect(spy).toHaveBeenCalledTimes(3);
});

it('returns the ETag of an immutable PUT and sends its MD5 and digest metadata', async () => {
  const spy = send().mockResolvedValue({ ETag: '"bb"' } as never), metadata = { sha256: 'c'.repeat(64) };
  await expect(r2Storage({ ...env, R2_BUCKET: 'bucket' }).put('builds/gfs/1/a.bin', Uint8Array.of(1), { ifNoneMatch: '*' }, 'application/octet-stream', 'md5', metadata)).resolves.toBe('"bb"');
  expect((spy.mock.calls[0]![0] as PutObjectCommand).input).toMatchObject({ Key: 'builds/gfs/1/a.bin', IfNoneMatch: '*', ContentMD5: 'md5', Metadata: metadata });
});

describe('R2 bucket lock preflight', () => {
  const lockEnv = { CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID, R2_BUCKET: issuer.R2_BUCKET, CLOUDFLARE_API_TOKEN: 'api-token' };
  const rule = { enabled: true, prefix: 'builds/', condition: { type: 'Age', maxAgeSeconds: Math.ceil(BUILD_BUDGETS.elapsedMs / 1000) } };
  const response = (rules: unknown, success = true) => Response.json({ success, result: { rules } });
  const futurePlan = () => ({ ...plan, deadlineAt: new Date(Date.now() + 30_000).toISOString() });
  const fetching = (result: Response) => vi.fn<typeof fetch>().mockResolvedValue(result);
  it('accepts covering age, indefinite and sufficiently distant date rules', async () => {
    const current = futurePlan();
    for (const value of [rule, { ...rule, prefix: '', condition: { type: 'Indefinite' } },
      { ...rule, prefix: `builds/${current.model}/${current.buildId}/`, condition: { type: 'Date', date: new Date(Date.parse(current.deadlineAt)).toISOString() } }]) {
      const fetchImpl = fetching(response([value]));
      await assertBuildBucketLock(lockEnv, current, fetchImpl);
      expect(fetchImpl).toHaveBeenCalledWith(`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/r2/buckets/bucket/lock`,
        expect.objectContaining({ headers: { authorization: 'Bearer api-token' }, signal: expect.any(AbortSignal) }));
    }
  });
  it('caps the lock request deadline at fifteen seconds', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await assertBuildBucketLock(lockEnv, futurePlan(), fetching(response([rule])));
    expect(timeout).toHaveBeenCalledWith(15_000);
  });
  it('retries network errors, 429 and 5xx', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(new Response('', { status: 429 })).mockResolvedValue(response([rule]));
    await withBackoff(() => assertBuildBucketLock(lockEnv, futurePlan(), fetchImpl));
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
  it('rejects absent, disabled, incomplete, narrow, short and failed rules', async () => {
    const current = futurePlan();
    for (const result of [response([]), response(undefined), response([{ ...rule, enabled: false }]),
      response([{ ...rule, prefix: `builds/${current.model}/${current.buildId}/tiles/` }]),
      response([{ ...rule, prefix: 'builds/icon-eu/' }]), response([{ ...rule, condition: { type: 'Age', maxAgeSeconds: 3600 } }]),
      response([{ ...rule, condition: { type: 'Date', date: new Date(Date.parse(current.deadlineAt) - 1).toISOString() } }]),
      response([rule], false), new Response('', { status: 403 }), new Response('{')]) {
      await expect(assertBuildBucketLock(lockEnv, current, fetching(result))).rejects.toThrow();
    }
    await expect(assertBuildBucketLock({ ...lockEnv, CLOUDFLARE_API_TOKEN: '' }, current)).rejects.toThrow('API token');
  });
  it('bounds response bytes', async () => {
    await expect(assertBuildBucketLock(lockEnv, futurePlan(), fetching(new Response(new Uint8Array(262145))))).rejects.toThrow('byte budget');
  });
  it.each(['headers', 'body'])('aborts stalled %s at the plan deadline', async stage => {
    const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
      const signal = init!.signal!;
      if (stage === 'headers') return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      return new Response(new ReadableStream({ start() {} }));
    });
    await expect(assertBuildBucketLock(lockEnv, { ...plan, deadlineAt: new Date(Date.now() + 50).toISOString() }, fetchImpl)).rejects.toThrow();
  });
});

describe('R2 shard credentials', () => {
  it('scopes source reads to the configured producer while writes retain the public model identity', async () => {
    const product = getProduct('av-wrf')!, cycle = '2026-11-04T00:00:00.000Z';
    const sourcePrefix = privateUpstreamPrefix(sourceModelId(product), sourceCycleParts(cycle));
    const sourcePin = { key: `${sourcePrefix}_ready.json`, bytes: 55, sha256: 'a'.repeat(64) };
    const aliasedPlan = { ...plan, model: product.modelId, cycle, sourcePin };
    clock();
    const spy = send().mockResolvedValue({ ContentLength: 1, ETag: 'etag' } as never);
    expect(sourceModelId(product)).not.toBe(product.modelId);
    const envelope = Buffer.from(sealShardCredentials(issuer, aliasedPlan));
    await r2ShardStorage(shard, aliasedPlan, envelope).head(sourcePin.key);
    expect(jwtPayload(await jwtOf(spy)).paths.prefixPaths)
      .toEqual([`builds/${product.modelId}/${plan.buildId}/`, 'coverage/', 'terrain/prepared/', sourcePrefix]);
    for (const source of [product.modelId, 'other-source']) {
      const wrongSource = { ...aliasedPlan, sourcePin: { ...sourcePin, key: `${privateUpstreamPrefix(source, sourceCycleParts(cycle))}_ready.json` } };
      expect(() => sealShardCredentials(issuer, wrongSource)).toThrow('must identify the model cycle');
      expect(() => r2ShardStorage(shard, wrongSource, envelope)).toThrow('must identify the model cycle');
    }
    expect(() => sealShardCredentials(issuer, { ...aliasedPlan, model: 'unregistered' })).toThrow('requires a configured model');
  });

  it.each([undefined, { key: 'upstream/gfs/20261104/18/_ready.json', bytes: 55, sha256: 'a'.repeat(64) }])(
    'signs action and path scoped credentials with upstream receipt %j', async sourcePin => {
    clock();
    const spy = send().mockImplementation(async command => command.constructor.name === 'GetObjectCommand'
      ? okBody(Uint8Array.of(1)) : { ContentLength: 1, ETag: 'etag' } as never);
    const activePlan = { ...plan, ...(sourcePin ? { sourcePin } : {}) };
    const envelope = Buffer.from(sealShardCredentials(issuer, activePlan)), shardStore = r2ShardStorage(shard, activePlan, envelope);
    await shardStore.get('coverage/test');
    await shardStore.head('coverage/test');
    await shardStore.put('builds/test', Uint8Array.of(1), {});
    await expect(shardStore.list('')).rejects.toThrow('cannot list');
    await expect(shardStore.delete(['key'])).rejects.toThrow('cannot delete');
    expect(spy).toHaveBeenCalledTimes(3);
    const credentials = await Promise.all(spy.mock.contexts.map(client => (client as S3Client).config.credentials()));
    expect(credentials[0]).toEqual(credentials[1]);
    expect(credentials[0]).not.toEqual(credentials[2]);
    const prefix = `builds/${plan.model}/${plan.buildId}/`, upstream = sourcePin ? ['upstream/gfs/20261104/18/'] : [];
    if (sourcePin) {
      expect(() => r2ShardStorage(shard, { ...activePlan, sourcePin: { ...sourcePin, sha256: 'b'.repeat(64) } }, envelope)).toThrow('unauthenticated');
      const wrongCycle = { ...activePlan, cycle: '2026-11-05T18:00:00.000Z' };
      expect(() => sealShardCredentials(issuer, wrongCycle)).toThrow('must identify the model cycle');
      expect(() => r2ShardStorage(shard, wrongCycle, envelope)).toThrow('must identify the model cycle');
      expect(() => sealShardCredentials(issuer, { ...activePlan, cycle: '2026-11-04T18:30:00.000Z' })).toThrow('exact ISO UTC source hour');
    }
    for (const [index, actions, prefixPaths] of [[0, ['GetObject', 'HeadObject'], [prefix, 'coverage/', 'terrain/prepared/', ...upstream]], [2, ['PutObject'], [prefix]]] as const) {
      const credential = credentials[index]!;
      expect(credential.accessKeyId).toBe(env.R2_ACCESS_KEY_ID);
      const token = Buffer.from(credential.sessionToken!, 'base64').toString();
      expect(token.startsWith('jwt/')).toBe(true);
      const jwt = token.slice(4), [header, payload, signature] = jwt.split('.');
      expect(JSON.parse(Buffer.from(header!, 'base64url').toString())).toEqual({ alg: 'HS256', typ: 'JWT' });
      expect(JSON.parse(Buffer.from(payload!, 'base64url').toString())).toEqual({
        bucket: 'bucket', actions, paths: { prefixPaths, objectPaths: [] },
        sub: env.CLOUDFLARE_ACCOUNT_ID, iss: env.R2_ACCESS_KEY_ID, aud: `${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`,
        iat: NOW / 1000, exp: Date.parse(plan.deadlineAt) / 1000
      });
      expect(signature).toBe(createHmac('sha256', env.R2_SECRET_ACCESS_KEY).update(`${header}.${payload}`).digest('base64url'));
      expect(credential.secretAccessKey).toBe(createHash('sha256').update(jwt).digest('hex'));
    }
  });

  it('caps expiry at the build budget and rejects expired or invalid deadlines', async () => {
    const now = clock(), spy = send().mockResolvedValue({ ContentLength: 1, ETag: 'etag' } as never);
    await makeStore({ ...plan, deadlineAt: '2026-11-04T23:00:00.000Z' }).head('key');
    expect(jwtPayload(await jwtOf(spy, 0)).exp).toBe((Date.now() + BUILD_BUDGETS.elapsedMs) / 1000);
    const deadline = Date.parse(plan.deadlineAt);
    now.mockReturnValue(deadline - 30_000);
    await makeStore(plan).head('key');
    expect(jwtPayload(await jwtOf(spy, 1)).exp).toBe(deadline / 1000);
    now.mockReturnValue(deadline);
    expect(() => makeStore(plan)).toThrow('deadline expired');
    now.mockReturnValue(NOW);
    for (const deadlineAt of ['2026-11-04T19:10:00.000Z', 'invalid']) expect(() => makeStore({ ...plan, deadlineAt })).toThrow('deadline');
    expect(() => makeStore({ ...plan, buildId: '../other' })).toThrow('identity');
  });

  it('authenticates the envelope, key and every plan identity field', () => {
    clock();
    const envelope = sealShardCredentials(issuer, plan), parsed = JSON.parse(envelope);
    expect(envelope).not.toContain(env.R2_SECRET_ACCESS_KEY);
    expect(envelope).not.toContain('sessionToken');
    expect(sealShardCredentials(issuer, plan)).not.toBe(envelope);
    const open = (environment = shard, identity = plan, data = envelope) => r2ShardStorage(environment, identity, Buffer.from(data));
    expect(() => open()).not.toThrow();
    expect(() => open({ ...shard, FORECAST_SHARD_CREDENTIAL_KEY: 'cd'.repeat(32) })).toThrow('unauthenticated');
    expect(() => open({ ...shard, R2_BUCKET: 'other' })).toThrow('unauthenticated');
    expect(() => open(shard, { ...plan, model: 'icon-eu' as 'gfs' })).toThrow('unauthenticated');
    expect(() => open(shard, { ...plan, buildId: plan.buildId.replace(/0$/, '1') })).toThrow('unauthenticated');
    expect(() => open(shard, { ...plan, deadlineAt: '2026-11-04T19:51:00.000Z' })).toThrow('unauthenticated');
    const ciphertext = Buffer.from(parsed.ciphertext, 'base64'); ciphertext[0] ^= 1;
    expect(() => open(shard, plan, JSON.stringify({ ...parsed, ciphertext: ciphertext.toString('base64') }))).toThrow('unauthenticated');
    expect(() => open(shard, plan, '{}')).toThrow('unauthenticated');
    const iv = Buffer.alloc(12), cipher = createCipheriv('aes-256-gcm', Buffer.from(shard.FORECAST_SHARD_CREDENTIAL_KEY, 'hex'), iv);
    cipher.setAAD(Buffer.from(JSON.stringify([shard.R2_BUCKET, plan.model, plan.buildId, plan.deadlineAt])));
    const malformed = Buffer.concat([cipher.update(JSON.stringify({ read: {}, write: {} })), cipher.final()]);
    const sealed = { iv: iv.toString('base64'), ciphertext: malformed.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
    expect(() => open(shard, plan, JSON.stringify(sealed))).toThrow('unauthenticated');
    expect(() => open({ ...shard, FORECAST_SHARD_CREDENTIAL_KEY: '' })).toThrow('FORECAST_SHARD_CREDENTIAL_KEY');
    expect(() => open(shard, plan, 'x'.repeat(16 * 1024 + 1))).toThrow('byte budget');
    expect(() => sealShardCredentials({ ...issuer, R2_ACCESS_KEY_ID: 'a'.repeat(20_000) }, plan)).toThrow('byte budget');
  });
});

describe('R2 S3 client configuration', () => {
  it('reconciles a lock 409 by proving the raced object byte-for-byte', async () => {
    const bytes = Buffer.from('immutable'), digest = createHash('sha256').update(bytes).digest('hex');
    const head = vi.fn().mockResolvedValueOnce(null).mockResolvedValue({ size: bytes.length, etag: 'existing', metadata: { sha256: digest } });
    const get = vi.fn().mockResolvedValue({ bytes, etag: 'existing' });
    const put = vi.fn().mockRejectedValue(status('ObjectLockedByBucketPolicy', 409));
    await expect(writeImmutable({ head, get, put }, 'key', bytes, { contentType: 'application/octet-stream', requireDigestMetadata: true })).resolves.toMatchObject({ bytes: bytes.byteLength });
    expect(put).toHaveBeenCalledOnce();
    expect(get).toHaveBeenCalledOnce();
    head.mockReset().mockResolvedValueOnce(null).mockResolvedValue({ size: bytes.length, etag: 'existing', metadata: { sha256: digest } });
    get.mockResolvedValue({ bytes: Buffer.from('different'), etag: 'existing' });
    await expect(writeImmutable({ head, get, put }, 'key', bytes, { contentType: 'application/octet-stream', requireDigestMetadata: true })).rejects.toThrow('hash mismatch');
  });

  it('fails a successful multi-delete response containing locked object errors', async () => {
    send().mockResolvedValue({ Errors: [{ Key: 'key', Code: 'ObjectLockedByBucketPolicy' }] } as never);
    await expect(store().delete(['key'])).rejects.toThrow('ObjectLockedByBucketPolicy');
  });
  it('chunks multi-delete requests into 100-key batches in order', async () => {
    const keys = Array.from({ length: 250 }, (_, i) => `builds/gfs/old/key-${i}`);
    const batches: string[][] = [];
    send().mockImplementation(async command => {
      expect(command).toBeInstanceOf(DeleteObjectsCommand);
      batches.push(((command as DeleteObjectsCommand).input.Delete?.Objects ?? []).map(item => item.Key!));
      return {} as never;
    });
    await store().delete(keys);
    expect(batches.map(batch => batch.length)).toEqual([100, 100, 50]);
    expect(batches.flat()).toEqual(keys);
  });
  it('retries a timed-out multi-delete batch and skips empty key lists while honoring aborts', async () => {
    const spy = send();
    await store().delete([]);
    expect(spy).not.toHaveBeenCalled();
    const controller = new AbortController();
    controller.abort(new Error('already aborted'));
    await expect(store().delete([], controller.signal)).rejects.toThrow('already aborted');
    expect(spy).not.toHaveBeenCalled();
    const keys = Array.from({ length: 150 }, (_, i) => `builds/gfs/old/key-${i}`);
    let batch2Attempts = 0;
    const deleted: string[] = [];
    spy.mockImplementation(async command => {
      const chunk = ((command as DeleteObjectsCommand).input.Delete?.Objects ?? []).map(item => item.Key!);
      if (chunk[0] === 'builds/gfs/old/key-100' && ++batch2Attempts === 1) {
        throw Object.assign(new Error('socket timeout'), { name: 'TimeoutError' });
      }
      deleted.push(...chunk);
      return {} as never;
    });
    await withBackoff(() => store().delete(keys));
    expect(batch2Attempts).toBe(2);
    expect(deleted).toEqual(keys);
  });
  it('preserves listed object sizes and ETags and distinguishes missing metadata from zero bytes', async () => {
    const lastModified = new Date('2026-11-01T00:00:00Z');
    const spy = send().mockResolvedValue({ Contents: [
      { Key: 'a', LastModified: lastModified, Size: 42, ETag: '"aa"' }, { Key: 'b', LastModified: lastModified, Size: 0 }, { Key: 'c', LastModified: lastModified, ETag: '"cc"' }
    ] } as never);
    expect(await store().list('')).toEqual([
      { key: 'a', lastModified, size: 42, etag: '"aa"' },
      { key: 'b', lastModified, size: 0 },
      { key: 'c', lastModified, etag: '"cc"' }
    ]);
    spy.mockResolvedValue({ Contents: [{ Key: 'a', LastModified: lastModified, Size: -1 }] } as never);
    await expect(store().list('')).rejects.toThrow('Invalid object listing size');
  });

  it('bounds empty truncated pages even when every continuation token is new', async () => {
    let pages = 0;
    send().mockImplementation(async () => ({ Contents: [], IsTruncated: true, NextContinuationToken: `page-${++pages}` }) as never);
    await expect(store().list('builds/gfs/')).rejects.toThrow('page budget');
    expect(pages).toBe(1000);
  });

  const prefix = 'builds/gfs/';
  const listed = async (onBatch: (objects: unknown[]) => void = () => {}) => { for await (const objects of store().listBuilds!(prefix)) onBatch(objects); };
  it('lists more than 100,000 objects through lazy bounded build inventories', async () => {
    const lastModified = new Date('2026-11-01T00:00:00Z');
    const spy = send().mockImplementation(async command => {
      const input = (command as ListObjectsV2Command).input;
      if (input.Delimiter) return { CommonPrefixes: [{ Prefix: `${prefix}first/` }, { Prefix: `${prefix}second/` }] } as never;
      const page = Number(input.ContinuationToken ?? 0);
      return { Contents: Array.from({ length: 1000 }, (_, i) => ({ Key: `${input.Prefix}${page * 1000 + i}`, LastModified: lastModified, Size: 1 })),
        IsTruncated: page < 59, NextContinuationToken: String(page + 1) } as never;
    });
    let count = 0, batches = 0;
    await listed(objects => {
      expect(objects).toHaveLength(60_000);
      expect(spy).toHaveBeenCalledTimes(++batches * 60 + 1);
      expect(objects.every(object => (object as { key: string }).key.startsWith(`${prefix}${batches === 1 ? 'first' : 'second'}/`))).toBe(true);
      count += objects.length;
    });
    expect(count).toBe(120_000);
  });

  it('shares the existing page limit across build prefixes and their objects', async () => {
    let firstPages = 0;
    const spy = send().mockImplementation(async command => {
      const input = (command as ListObjectsV2Command).input;
      if (input.Delimiter) return { CommonPrefixes: [{ Prefix: `${prefix}first/` }, { Prefix: `${prefix}second/` }] } as never;
      if (input.Prefix === `${prefix}first/`) return { IsTruncated: ++firstPages < 998, NextContinuationToken: `first-${firstPages}` } as never;
      return { IsTruncated: true, NextContinuationToken: 'second-page' } as never;
    });
    await expect(listed(objects => expect(objects).toHaveLength(0))).rejects.toThrow('page budget');
    expect(spy).toHaveBeenCalledTimes(1000);
  });

  it('rejects foreign or repeated build prefixes before collecting their payloads', async () => {
    const spy = send();
    for (const child of ['builds/rrfs/other/', `${prefix}nested/build/`]) {
      spy.mockResolvedValue({ CommonPrefixes: [{ Prefix: child }] } as never);
      await expect(listed()).rejects.toThrow('build prefix');
    }
    spy.mockImplementation(async command => (command as ListObjectsV2Command).input.Delimiter
      ? { CommonPrefixes: [{ Prefix: `${prefix}first/` }, { Prefix: `${prefix}first/` }] } as never : { Contents: [] } as never);
    await expect(listed()).rejects.toThrow('repeated build prefix');
  });

  it('rejects nested delimiter contents before yielding a partial build inventory', async () => {
    const child = `${prefix}build/`;
    const spy = send().mockResolvedValue({
      Contents: [{ Key: `${child}old`, LastModified: new Date('2026-11-01T00:00:00Z'), Size: 1 }], CommonPrefixes: [{ Prefix: child }]
    } as never);
    let yielded = 0;
    await expect(listed(() => { yielded++; })).rejects.toThrow('Nested object');
    expect(yielded).toBe(0);
    expect(spy).toHaveBeenCalledOnce();
  });

  it.each(['list', 'delete'] as const)('stops %s between provider batches when cancelled', async operation => {
    const controller = new AbortController();
    const spy = send().mockImplementation(async () => {
      controller.abort(new Error('cancel maintenance'));
      return { Contents: [], IsTruncated: true, NextContinuationToken: 'next' } as never;
    });
    const s = store();
    const pending = operation === 'list' ? s.list('builds/gfs/', controller.signal) : s.delete(Array.from({ length: 1001 }, (_, i) => `key-${i}`), controller.signal);
    await expect(pending).rejects.toThrow('cancel maintenance');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toEqual({ abortSignal: controller.signal });
  });

  it('rejects a truncated object stream even when no Range was requested', async () => {
    const spy = send().mockResolvedValue({ ContentLength: 4, ETag: 'etag', Body: Readable.from([Uint8Array.of(1, 2)]) } as never);
    await expect(store().get('manifest')).rejects.toThrow('response length');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it.each(['ECONNRESET', 'ETIMEDOUT', 'ERR_STREAM_PREMATURE_CLOSE'])('restarts a GET after %s without retaining partial bytes', async code => {
    const failed = failingBody(code);
    const spy = send().mockResolvedValueOnce({ ContentLength: 2, ETag: 'etag', Body: failed } as never).mockResolvedValueOnce(okBody());
    const result = await withBackoff(() => store().get('terrain/tile.tif', { offset: 7, length: 2 }, 2));
    expect([...result!.bytes]).toEqual([1, 2]);
    expect(failed.destroyed).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);
    for (const [command] of spy.mock.calls) expect(command.input).toMatchObject({ Key: 'terrain/tile.tif', Range: 'bytes=7-8' });
  });

  it('admits each retry before transferring another response body', async () => {
    const failed = failingBody(), spy = send().mockResolvedValueOnce({ ContentLength: 2, ETag: 'etag', Body: failed } as never);
    const onRetry = vi.fn(() => { throw new Error('transfer budget exceeded'); });
    await expect(withBackoff(() => store().get('terrain/tile.tif', { offset: 7, length: 2 }, 2, undefined, onRetry))).rejects.toThrow('transfer budget exceeded');
    expect(onRetry).toHaveBeenCalledOnce();
    expect(spy).toHaveBeenCalledOnce();
    expect(failed.destroyed).toBe(true);
    expect(await clientOf(spy).config.maxAttempts()).toBe(1);
  });

  it.each([
    coded('reset', 'ECONNRESET'), Object.assign(new Error('timeout'), { name: 'TimeoutError' }), status('throttled', 429), status('unavailable', 503)
  ])('retries a budgeted transport failure before the body: $message', async failure => {
    const order: string[] = [];
    const spy = send().mockImplementationOnce(async () => { order.push('send'); throw failure; })
      .mockImplementationOnce(async () => { order.push('send'); return okBody(); });
    const result = await withBackoff(() => store().get('tile', { offset: 0, length: 2 }, 2, undefined, () => { order.push('reserve'); }));
    expect([...result!.bytes]).toEqual([1, 2]);
    expect(order).toEqual(['send', 'reserve', 'send']);
    expect(await clientOf(spy).config.maxAttempts()).toBe(1);
  });

  it.each([true, false])('shares the attempt budget across transport and partial-body failures (metered: %s)', async metered => {
    const order: string[] = [], failed = failingBody();
    const spy = send().mockImplementationOnce(async () => { order.push('send'); throw coded('reset', 'ECONNRESET'); })
      .mockImplementationOnce(async () => { order.push('send'); return { ContentLength: 2, ETag: 'etag', Body: failed } as never; })
      .mockImplementationOnce(async () => { order.push('send'); return okBody(); });
    const onRetry = metered ? () => { order.push('reserve'); } : undefined;
    const result = await withBackoff(() => store().get('tile', { offset: 0, length: 2 }, 2, undefined, onRetry));
    expect([...result!.bytes]).toEqual([1, 2]);
    expect(order).toEqual(metered ? ['send', 'reserve', 'send', 'reserve', 'send'] : ['send', 'send', 'send']);
    expect(await clientOf(spy).config.maxAttempts()).toBe(1);
    expect(failed.destroyed).toBe(true);
  });

  it('cancels an HTTP error body before SDK deserialization and retries its status', async () => {
    const body = Readable.from([Buffer.alloc(4096)]), order: string[] = [];
    const spy = handled(async () => {
      order.push('send');
      return { response: order.filter(value => value === 'send').length === 1
        ? { statusCode: 503, headers: { 'content-length': '4096' }, body }
        : { statusCode: 206, headers: { 'content-length': '2', etag: 'etag' }, body: Readable.from([Uint8Array.of(1, 2)]) } };
    });
    // SDK setup can take real I/O turns before the first response schedules a retry.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = store().get('tile', { offset: 0, length: 2 }, 2, undefined, () => { order.push('reserve'); });
    await vi.waitFor(() => expect(body.destroyed).toBe(true));
    await vi.runAllTimersAsync();
    const result = await pending;
    expect([...result!.bytes]).toEqual([1, 2]);
    expect(order).toEqual(['send', 'reserve', 'send']);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it.each(['declared', 'streamed'])('bounds an SDK error body with %s oversize', async kind => {
    const body = Readable.from([Buffer.alloc(32)]);
    const spy = handled(async () => ({ response: { statusCode: 400, headers: kind === 'declared' ? { 'content-length': '32' } : {}, body } }));
    await expect(store().get('tile', undefined, 2)).rejects.toThrow('read byte budget');
    expect(spy).toHaveBeenCalledOnce();
    expect(body.destroyed).toBe(true);
  });

  it('stops after eight failed budgeted transport attempts spread over at least 90 seconds, logging each retry', async () => {
    const sentAt: number[] = [], onRetry = vi.fn(), warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const spy = send().mockImplementation(async () => { sentAt.push(Date.now()); throw status('unavailable', 503); });
    await expect(withBackoff(() => store().get('tile', undefined, 2, undefined, onRetry))).rejects.toThrow('unavailable');
    expect(spy).toHaveBeenCalledTimes(8);
    expect(onRetry).toHaveBeenCalledTimes(7);
    expect(sentAt.at(-1)! - sentAt[0]!).toBeGreaterThanOrEqual(90_000);
    expect(warn).toHaveBeenCalledTimes(7);
    expect(JSON.parse(String(warn.mock.calls[0]![0]))).toEqual({ event: 'r2-retry', operation: 'get', key: 'tile', attempt: 1, status: 503, error: 'unavailable' });
  });

  it('cancels a budgeted transport retry during backoff', async () => {
    const controller = new AbortController(), reason = new Error('cancel request'), onRetry = vi.fn();
    const spy = send().mockRejectedValue(coded('reset', 'ECONNRESET'));
    const pending = store().get('tile', undefined, 2, controller.signal, onRetry);
    await nextTurn();
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(spy).toHaveBeenCalledOnce();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it.each([403, 404])('does not retry a budgeted HTTP %i response', async code => {
    const spy = send().mockRejectedValue(Object.assign(status('denied', code), { $retryable: {} })), onRetry = vi.fn();
    const pending = store().get('tile', undefined, 2, undefined, onRetry);
    if (code === 404) await expect(pending).resolves.toBeNull();
    else await expect(pending).rejects.toThrow('denied');
    expect(spy).toHaveBeenCalledOnce();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('stops before a transport retry when admission fails', async () => {
    const spy = send().mockRejectedValue(coded('reset', 'ECONNRESET'));
    const onRetry = vi.fn(() => { throw new Error('transfer budget exceeded'); });
    await expect(withBackoff(() => store().get('tile', undefined, 2, undefined, onRetry))).rejects.toThrow('transfer budget exceeded');
    expect(spy).toHaveBeenCalledOnce();
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('bounds failed body attempts and preserves the final cause with the object range', async () => {
    const failure = coded('aborted', 'ECONNRESET'), bodies: Readable[] = [];
    const spy = send().mockImplementation(async () => {
      const body = Readable.from((async function* () { yield Uint8Array.of(99); throw failure; })());
      bodies.push(body);
      return { ContentLength: 2, ETag: 'etag', Body: body } as never;
    });
    await expect(withBackoff(() => store().get('terrain/tile.tif', { offset: 7, length: 2 }, 2)))
      .rejects.toMatchObject({ message: 'R2 GET terrain/tile.tif (bytes 7–8): aborted [ECONNRESET]', cause: failure });
    expect(spy).toHaveBeenCalledTimes(8);
    expect(bodies.every(body => body.destroyed)).toBe(true);
  });

  it('bounds a stalled response body even after the SDK returned its headers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    const stalled = new Readable({ read() {} });
    const spy = send().mockResolvedValueOnce({ ContentLength: 2, ETag: 'etag', Body: stalled } as never).mockResolvedValueOnce(okBody());
    const pending = store().get('terrain/tile.tif');
    await nextTurn();
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect([...(await pending)!.bytes]).toEqual([1, 2]);
    expect(stalled.destroyed).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['body', 'backoff'])('preserves caller cancellation during %s without another GET', async phase => {
    const controller = new AbortController(), reason = new Error('cancel import');
    const body = phase === 'body' ? new Readable({ read() {} }) : failingBody();
    const spy = send().mockResolvedValue({ ContentLength: 2, ETag: 'etag', Body: body } as never);
    const pending = store().get('tile', undefined, 2, controller.signal);
    await nextTurn();
    if (phase === 'backoff') expect(body.destroyed).toBe(true);
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(body.destroyed).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it.each(['missing-etag', 'declared-size', 'stream-size', 'unexpected-error'])('does not retry %s and destroys the abandoned body', async failure => {
    const body = failure === 'unexpected-error'
      ? Readable.from((async function* () { yield new Uint8Array(); throw new Error('invalid stream'); })())
      : Readable.from([Uint8Array.of(1, 2, 3)]);
    const spy = send().mockResolvedValue({ ContentLength: failure === 'declared-size' ? 3 : 2, ETag: failure === 'missing-etag' ? undefined : 'etag', Body: body } as never);
    await expect(store().get('tile', undefined, 2)).rejects.toThrow('R2 GET tile');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(body.destroyed).toBe(true);
  });

  it('returns missing objects without retrying', async () => {
    const spy = send().mockRejectedValueOnce(status('NoSuchKey', 404));
    await expect(store().get('missing')).resolves.toBeNull();
    expect(spy).toHaveBeenCalledOnce();
  });

  it('preserves object digest metadata on immutable puts and heads', async () => {
    const metadata = { sha256: 'a'.repeat(64) }, s = store();
    const spy = send().mockResolvedValue({ ContentLength: 2, ETag: 'etag', Metadata: metadata } as never);
    await s.put('shard', Uint8Array.of(1, 2), { ifNoneMatch: '*' }, 'application/octet-stream', undefined, metadata);
    expect(spy.mock.calls[0][0].input).toMatchObject({ Metadata: metadata, IfNoneMatch: '*' });
    expect(await s.head('shard')).toEqual({ size: 2, etag: 'etag', metadata });
  });

  it('aborts a put request and its retries with the caller signal', async () => {
    const controller = new AbortController();
    const spy = send().mockImplementation(async (_command, options) => {
      expect((options as { abortSignal?: AbortSignal }).abortSignal).toBe(controller.signal);
      controller.abort(new Error('Shard cancelled'));
      throw status('SlowDown', 503);
    });
    await expect(store().put('shard', Uint8Array.of(1), { ifNoneMatch: '*', signal: controller.signal })).rejects.toThrow('Shard cancelled');
    expect(spy).toHaveBeenCalledOnce();
  });

  it.each(['deadline', 'cancellation'])('preserves the %s reason when the SDK aborts a HEAD request', async kind => {
    const controller = new AbortController();
    const reason = kind === 'deadline' ? new DOMException('The operation was aborted due to timeout', 'TimeoutError') : new Error('Publication interrupted');
    const spy = send().mockImplementation(async () => { controller.abort(reason); throw Object.assign(new Error('Request aborted'), { name: 'AbortError' }); });
    await expect(store().head('terrain/checkpoints/window.bin', controller.signal)).rejects.toBe(reason);
    expect(spy).toHaveBeenCalledOnce();
  });

  it('backs off HEAD 503s on the GET schedule', async () => {
    const sentAt: number[] = [];
    handled(async () => {
      sentAt.push(Date.now());
      return { response: sentAt.length < 5 ? { statusCode: 503, headers: {}, body: Readable.from([]) }
        : { statusCode: 200, headers: { 'content-length': '2', etag: 'etag' }, body: Readable.from([]) } };
    });
    expect(await withBackoff(() => store().head('tile'))).toMatchObject({ size: 2, etag: 'etag' });
    expect(sentAt).toHaveLength(5);
    expect(sentAt.at(-1)! - sentAt[0]!).toBeGreaterThanOrEqual(15_000);
  });

  it('gives every call in a sustained 503 burst its full attempt budget', async () => {
    const spy = send().mockRejectedValue(status('unavailable', 503)), s = store();
    const outcomes = await withBackoff(() => Promise.allSettled(Array.from({ length: 20 }, (_, i) => s.head(`tile-${i}`))));
    expect(outcomes.every(outcome => outcome.status === 'rejected')).toBe(true);
    expect(spy).toHaveBeenCalledTimes(160);
    expect(await clientOf(spy).config.maxAttempts()).toBe(1);
  });

  it.each(['head', 'list', 'delete'] as const)('cancels a %s retry during backoff', async method => {
    const controller = new AbortController(), reason = new Error('cancel maintenance');
    const spy = send().mockRejectedValue(status('unavailable', 503)), s = store();
    const pending = method === 'head' ? s.head('tile', controller.signal) : method === 'list' ? s.list('builds/', controller.signal) : s.delete(['tile'], controller.signal);
    await nextTurn();
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(spy).toHaveBeenCalledOnce();
  });

  it.each([
    ['a timed-out request', Object.assign(new Error('socket timeout'), { name: 'TimeoutError' })],
    ['a clock-skew 403 the SDK corrected', status('RequestTimeTooSkewed', 403, { clockSkewCorrected: true })]
  ])('retries a HEAD after %s', async (_, failure) => {
    const spy = send().mockImplementationOnce(async () => {
      await new Promise(resolve => { setTimeout(resolve, 30_000); });
      throw failure;
    }).mockResolvedValueOnce({ ContentLength: 2, ETag: 'etag' } as never);
    expect(await withBackoff(() => store().head('tile'))).toMatchObject({ size: 2, etag: 'etag' });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('returns a missing HEAD without retrying', async () => {
    const spy = send().mockRejectedValue(status('missing', 404));
    expect(await store().head('tile')).toBeNull();
    expect(spy).toHaveBeenCalledOnce();
  });

  it('uses the R2 endpoint and required-only SDK checksums', () => {
    const options = r2ClientOptions(env)!;
    expect(options.endpoint).toBe(`https://${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`);
    expect(options.requestChecksumCalculation).toBe('WHEN_REQUIRED');
    expect(options.responseChecksumValidation).toBe('WHEN_REQUIRED');
    expect(r2ClientOptions({ ...env, R2_SESSION_TOKEN: 'session' }).credentials).toEqual({ accessKeyId: 'access', secretAccessKey: 'secret', sessionToken: 'session' });
  });

  it('sends only Content-MD5 on PUT while preserving the required DeleteObjects checksum', async () => {
    const requests: Array<{ method: string; checksums: Record<string, string> }> = [];
    const client = new S3Client({ ...r2ClientOptions(env), requestHandler: { async handle(request: { method: string; headers: Record<string, string> }) {
      const checksums = Object.fromEntries(Object.entries(request.headers).filter(([name]) => /checksum|content-md5|trailer/i.test(name)));
      requests.push({ method: request.method, checksums });
      return { response: { statusCode: 200, headers: {}, body: Buffer.from(request.method === 'POST' ? '<DeleteResult />' : '') } };
    } } });
    const bytes = Buffer.from('forecast payload'), contentMd5 = createHash('md5').update(bytes).digest('base64');
    try {
      await client.send(new PutObjectCommand({ Bucket: 'test-bucket', Key: 'forecast.bin', Body: bytes, ContentMD5: contentMd5 }));
      await client.send(new DeleteObjectsCommand({ Bucket: 'test-bucket', Delete: { Objects: [{ Key: 'forecast.bin' }], Quiet: true } }));
      expect(requests).toEqual([
        { method: 'PUT', checksums: { 'content-md5': contentMd5 } },
        { method: 'POST', checksums: { 'x-amz-sdk-checksum-algorithm': 'CRC32', 'x-amz-checksum-crc32': expect.stringMatching(/^[A-Za-z0-9+/]{6}==$/) } }
      ]);
    } finally { client.destroy(); }
  });

  it('requires credentials before constructing a client', () => {
    expect(() => r2ClientOptions({ ...env, R2_SECRET_ACCESS_KEY: '' })).toThrow(/R2_SECRET_ACCESS_KEY/);
  });
});
