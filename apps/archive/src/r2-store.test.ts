import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { createR2ArchiveStore, createR2ReadOnlyStore } from './r2-store.js';
import { putImmutableVerified, sha256Hex } from './storage.js';

const credentials = { accountId: 'test-account', bucket: 'windy-av-archive', accessKeyId: 'AKIA_TEST', secretAccessKey: 'SECRET_TEST' };
let server: ReturnType<typeof createServer>;

async function localR2(handle: (req: IncomingMessage, res: ServerResponse) => void) {
  server = createServer(handle).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test address');
  return { ...credentials, endpoint: `http://127.0.0.1:${address.port}`, retryBaseDelayMs: 1, maxAttempts: 3 };
}

afterEach(() => {
  vi.restoreAllMocks();
  server.close();
  server.closeAllConnections();
});

it('signs append-only PUTs and verifies a lost reply by reading back the 412', async () => {
  const payload = Uint8Array.of(10, 20, 30, 40);
  const requests: IncomingMessage[] = [];
  const puts: Buffer[] = [];
  const config = await localR2((req, res) => {
    requests.push(req);
    if (req.method === 'PUT') {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        puts.push(Buffer.concat(chunks));
        if (puts.length === 1) res.destroy();
        else res.writeHead(412).end();
      });
    } else res.end(payload);
  });
  const live = createR2ReadOnlyStore(config);
  expect(Object.keys(live).sort()).toEqual(['get', 'head', 'list']);
  const archive = createR2ArchiveStore(config);
  expect('delete' in archive).toBe(false);
  const write = (bytes: Uint8Array) => putImmutableVerified(archive, 'ledger/a b+?.bin', bytes, 'application/octet-stream');
  expect(await write(payload)).toMatchObject({ written: false, sha256: sha256Hex(payload) });
  expect(requests.map(req => req.method)).toEqual(['PUT', 'PUT', 'GET']);
  for (const req of requests) {
    expect(req.url).toMatch(/^\/windy-av-archive\/ledger\/a%20b%2B%3F.bin/);
    expect(req.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIA_TEST\/\d{8}\/auto\/s3\/aws4_request/);
    expect(req.headers['x-amz-date']).toMatch(/^\d{8}T\d{6}Z$/);
    if (req.method === 'PUT') {
      expect(req.headers['if-none-match']).toBe('*');
      expect(req.headers.authorization).toContain('if-none-match');
      expect(req.headers['x-amz-meta-sha256']).toBe(sha256Hex(payload));
    }
  }
  expect(puts).toEqual([Buffer.from(payload), Buffer.from(payload)]);
  await expect(write(Uint8Array.of(1, 2, 3, 4))).rejects.toThrow('different payload');
});

it('validates write conditions and metadata before sending, and preserves HEAD identity', async () => {
  let calls = 0;
  const store = createR2ArchiveStore(await localR2((req, res) => {
    calls++;
    if (req.method === 'HEAD') res.writeHead(200, { 'content-length': '2', etag: '"one"', 'x-amz-meta-sha256': 'test' });
    res.end();
  }));
  const bytes = Uint8Array.of(1, 2);
  await expect(store.put('x', bytes, { ifNoneMatch: '' as '*' })).rejects.toThrow('immutable');
  await expect(store.put('x', bytes, { ifNoneMatch: '*' }, undefined, { 'bad key': 'ok' })).rejects.toThrow('metadata key');
  await expect(store.put('x', bytes, { ifNoneMatch: '*' }, undefined, { ok: 'a\nb' })).rejects.toThrow('metadata value');
  expect(calls).toBe(0);
  expect((await putImmutableVerified(store, 'x', bytes, 'application/octet-stream')).written).toBe(true);
  expect(await store.head('x')).toEqual({ size: 2, etag: 'one', metadata: { sha256: 'test' } });
});

it('distinguishes unknown size from malformed length and missing keys', async () => {
  const store = createR2ReadOnlyStore(await localR2((req, res) => {
    if (req.url?.includes('/gzip')) res.writeHead(200, { 'content-encoding': 'gzip', etag: '"gz"' });
    else if (req.url?.includes('/bad')) res.writeHead(200, { 'content-length': 'invalid' });
    else res.writeHead(404);
    res.end();
  }));
  expect(await store.head('gzip')).toEqual({ size: -1, etag: 'gz', metadata: {} });
  await expect(store.head('bad')).rejects.toThrow(/Content-Length/i);
  expect(await store.head('missing')).toBeNull();
  expect(await store.get('missing')).toBeNull();
});

it('retries a short range and requires the requested interval and HTTP 206', async () => {
  const ranges: (string | undefined)[] = [];
  const store = createR2ReadOnlyStore(await localR2((req, res) => {
    ranges.push(req.headers.range);
    if (req.url?.includes('/whole')) res.end('123');
    else if (req.url?.includes('/wrong')) res.writeHead(206, { 'content-range': 'bytes 0-2/9' }).end('123');
    else if (req.url?.includes('/omitted')) res.writeHead(206).end('345');
    else if (req.url?.includes('/impossible')) res.writeHead(206, { 'content-range': 'bytes 2-4/4' }).end('345');
    else if (req.url?.includes('/unknown')) res.writeHead(206, { 'content-range': 'bytes 2-4/*' }).end('345');
    else if (ranges.length === 1) res.writeHead(206, { 'content-range': 'bytes 2-3/9' }).end('34');
    else res.writeHead(206, { etag: '"id"', 'content-range': 'bytes 2-4/9' }).end('345');
  }));
  const range = { offset: 2, length: 3 };
  await expect(store.get('bad', { offset: -1, length: 3 })).rejects.toThrow('Invalid byte range');
  expect(await store.get('part', range, 3)).toEqual({ bytes: Uint8Array.of(51, 52, 53), etag: 'id' });
  await expect(store.get('whole', range)).rejects.toThrow('HTTP 206');
  for (const key of ['wrong', 'omitted', 'impossible']) {
    await expect(store.get(key, range)).rejects.toThrow('Content-Range mismatch');
  }
  expect((await store.get('unknown', range))?.bytes).toEqual(Uint8Array.of(51, 52, 53));
  expect(ranges).toEqual(Array(7).fill('bytes=2-4'));
});

it('stops oversized declared and chunked replies before the body finishes', async () => {
  let calls = 0;
  const store = createR2ReadOnlyStore(await localR2((req, res) => {
    calls++;
    if (req.url?.includes('/chunks')) res.write('1234');
    else res.writeHead(200, { 'content-length': String(16 * 1024 * 1024 + 1) }).flushHeaders();
  }));
  await expect(store.get('chunks', undefined, 3)).rejects.toThrow('exceeds maxBytes');
  await expect(store.get('large', undefined, 3)).rejects.toThrow('exceeds maxBytes');
  await expect(store.list('prefix')).rejects.toThrow('exceeds maxBytes');
  expect(calls).toBe(3);
});

it('keeps the deadline through a stalled listing', async () => {
  let calls = 0;
  const config = await localR2((_req, res) => {
    if (++calls === 1) res.write('<ListBucketResult>');
    else res.end('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>');
  });
  const store = createR2ReadOnlyStore({ ...config, attemptTimeoutMs: 200 });
  expect(await store.list('test/')).toEqual([]);
  expect(calls).toBe(2);
});

it('retries 503 and 429 once each and stops on 403', async () => {
  let calls = 0;
  const store = createR2ReadOnlyStore(await localR2((_req, res) => {
    res.writeHead([503, 429, 200, 403][calls++] ?? 500).end('123');
  }));
  expect((await store.get('flaky'))?.bytes).toEqual(Uint8Array.of(49, 50, 51));
  await expect(store.get('forbidden')).rejects.toMatchObject({ $metadata: { httpStatusCode: 403 } });
  expect(calls).toBe(4);
});

it('preserves non-transient errors without retrying when the attempt timeout fires concurrently', async () => {
  let calls = 0;
  const store = createR2ReadOnlyStore(await localR2((req, res) => {
    calls++;
    if (req.url?.includes('/wrong')) res.writeHead(206, { 'content-range': 'bytes 0-2/9' }).end('123');
    else res.writeHead(403).end();
  }));
  const aborted: boolean[] = [];
  const raceTimeout = () => {
    const controller = new AbortController();
    const remove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.removeEventListener = (...args: Parameters<AbortSignal['removeEventListener']>) => {
      remove(...args);
      if (!controller.signal.aborted) {
        controller.abort(new DOMException('timed out', 'TimeoutError'));
        aborted.push(controller.signal.aborted);
      }
    };
    return controller.signal;
  };
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(raceTimeout);
  await expect(store.get('forbidden')).rejects.toMatchObject({ $metadata: { httpStatusCode: 403 } });
  expect(calls).toBe(1);
  await expect(store.get('wrong', { offset: 2, length: 3 })).rejects.toThrow('Content-Range mismatch');
  expect(calls).toBe(2);
  expect(aborted).toEqual([true, true]);
});

it('does not retry a permanent TLS handshake error', async () => {
  const config = await localR2(() => {});
  let calls = 0;
  server.on('connection', () => { calls++; });
  const store = createR2ReadOnlyStore({ ...config, endpoint: config.endpoint.replace('http:', 'https:') });
  await expect(store.get('x')).rejects.toMatchObject({ code: 'EPROTO' });
  expect(calls).toBe(1);
});

it('bounds hung and interrupted bodies per attempt and stops on caller abort', async () => {
  let calls = 0;
  const caller = new AbortController();
  const config = await localR2((_req, res) => {
    calls++;
    res.writeHead(200, { 'content-length': '3' });
    if (calls === 1) res.write('1');
    else if (calls === 2) { res.write('12'); setImmediate(() => res.destroy()); }
    else if (calls === 3) res.end('123');
    else { res.write('1'); caller.abort(new DOMException('Cancelled', 'AbortError')); }
  });
  const store = createR2ReadOnlyStore({ ...config, attemptTimeoutMs: 200 });
  expect((await store.get('slow'))?.bytes).toEqual(Uint8Array.of(49, 50, 51));
  await expect(store.get('cancel', undefined, undefined, caller.signal)).rejects.toThrow('Cancelled');
  expect(calls).toBe(4);
});

it('paginates with opaque tokens and decodes XML keys once', async () => {
  const queries: URLSearchParams[] = [];
  const store = createR2ReadOnlyStore(await localR2((req, res) => {
    queries.push(new URL(req.url!, 'http://localhost').searchParams);
    const content = queries.length === 1
      ? '<IsTruncated>true</IsTruncated><NextContinuationToken>t+2=</NextContinuationToken><Contents><Key>a/1&amp;2.json</Key><Size>10</Size></Contents>'
      : '<IsTruncated>false</IsTruncated><Contents><Key>a&#43;b&#x2F;c&#38;lt;.bin</Key><Size>4</Size></Contents>';
    res.end(`<ListBucketResult>${content}</ListBucketResult>`);
  }));
  expect((await store.list('a/')).map(({ key, size }) => [key, size])).toEqual([['a/1&2.json', 10], ['a+b/c&lt;.bin', 4]]);
  expect(queries.map(query => query.get('prefix'))).toEqual(['a/', 'a/']);
  expect(queries.map(query => query.get('continuation-token'))).toEqual([null, 't+2=']);
});

it('rejects repeated tokens, XML errors and incomplete list replies', async () => {
  let calls = 0;
  const store = createR2ReadOnlyStore(await localR2((_req, res) => {
    calls++;
    if (calls < 3) res.end('<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>same</NextContinuationToken></ListBucketResult>');
    else if (calls === 3) res.end('<Error><Code>AccessDenied</Code></Error>');
    else res.end('<Wrong/>');
  }));
  await expect(store.list('loop/')).rejects.toThrow(/repeated NextContinuationToken/);
  await expect(store.list('denied/')).rejects.toMatchObject({ name: 'AccessDenied' });
  expect(calls).toBe(3);
  await expect(store.list('incomplete/')).rejects.toThrow('Incomplete R2 listing');
  expect(calls).toBe(6);
});

it('bounds checkpoint discovery and sends exclusive cursors only on the initial page', async () => {
  const queries: URLSearchParams[] = [];
  const store = createR2ReadOnlyStore(await localR2((req, res) => {
    queries.push(new URL(req.url!, 'http://localhost').searchParams);
    const content = queries.length === 1 ? '<IsTruncated>true</IsTruncated><Contents><Key>a/first</Key></Contents>'
      : queries.length === 2 ? '<IsTruncated>true</IsTruncated><NextContinuationToken>continued</NextContinuationToken><CommonPrefixes><Prefix>a/1-</Prefix></CommonPrefixes>'
      : '<IsTruncated>false</IsTruncated><CommonPrefixes><Prefix>a/2-</Prefix></CommonPrefixes>';
    res.end(`<ListBucketResult>${content}</ListBucketResult>`);
  }));
  expect((await store.list('a/', undefined, { limit: 1 }))[0]?.key).toBe('a/first');
  expect(queries[0]?.get('max-keys')).toBe('1');
  expect(await store.list('a/', undefined, { delimiter: '-', startAfter: 'a/0-' })).toEqual([{ key: 'a/1-' }, { key: 'a/2-' }]);
  expect(queries.map(q => [q.get('delimiter'), q.get('start-after'), q.get('continuation-token')]))
    .toEqual([[null, null, null], ['-', 'a/0-', null], ['-', null, 'continued']]);
});
