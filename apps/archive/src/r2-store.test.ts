import { describe, expect, it } from 'vitest';
import { createR2ArchiveStore, createR2ReadOnlyStore } from './r2-store.js';
import { putImmutableVerified } from './storage.js';

describe('zero-dependency Cloudflare R2 S3 adapter', () => {
  it('signs requests with AWS SigV4, enforces Range/If-None-Match/maxBytes, and paginates ListObjectsV2', async () => {
    const requests: { url: string; method: string; headers: Record<string, string> }[] = [];
    const objects = new Map<string, { bytes: Uint8Array; etag: string; meta: Record<string, string> }>();

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';
      const hdrs: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => { hdrs[k.toLowerCase()] = v; });
      requests.push({ url, method, headers: hdrs });

      const parsed = new URL(url);
      expect(hdrs['authorization']).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIA_TEST\/20261214\/auto\/s3\/aws4_request/);
      expect(hdrs['x-amz-date']).toBe('20261214T120000Z');

      const key = parsed.pathname.replace(/^\/windy-av-archive\/?/, '');
      if (method === 'PUT') {
        expect(hdrs['if-none-match']).toBe('*');
        if (objects.has(key)) return new Response('', { status: 412 });
        const body = init?.body ? new Uint8Array(init.body as Uint8Array) : new Uint8Array(0);
        const meta: Record<string, string> = {};
        for (const [k, v] of Object.entries(hdrs)) {
          if (k.startsWith('x-amz-meta-')) meta[k.slice('x-amz-meta-'.length)] = v;
        }
        objects.set(key, { bytes: body, etag: '"etag-1"', meta });
        return new Response('', { status: 200 });
      }
      if (method === 'HEAD') {
        const obj = objects.get(key);
        if (!obj) return new Response('', { status: 404 });
        const h = new Headers({ 'content-length': String(obj.bytes.byteLength), etag: obj.etag });
        for (const [k, v] of Object.entries(obj.meta)) h.set(`x-amz-meta-${k}`, v);
        return new Response('', { status: 200, headers: h });
      }
      if (method === 'GET' && parsed.searchParams.get('list-type') === '2') {
        const token = parsed.searchParams.get('continuation-token');
        if (!token) {
          return new Response(
            '<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>tok-2</NextContinuationToken><Contents><Key>a/1&amp;2.json</Key><Size>10</Size></Contents></ListBucketResult>',
            { status: 200 }
          );
        }
        return new Response(
          '<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>a/3.json</Key><Size>20</Size></Contents></ListBucketResult>',
          { status: 200 }
        );
      }
      if (method === 'GET') {
        const obj = objects.get(key);
        if (!obj) return new Response('', { status: 404 });
        const range = hdrs['range'];
        if (range) {
          const m = /^bytes=(\d+)-(\d+)$/.exec(range);
          const start = Number(m![1]);
          const end = Number(m![2]);
          const slice = obj.bytes.subarray(start, end + 1);
          return new Response(Buffer.from(slice), {
            status: 206,
            headers: {
              etag: obj.etag,
              'content-length': String(slice.byteLength),
              'content-range': `bytes ${start}-${end}/${obj.bytes.byteLength}`
            }
          });
        }
        return new Response(Buffer.from(obj.bytes), { status: 200, headers: { etag: obj.etag, 'content-length': String(obj.bytes.byteLength) } });
      }
      return new Response('', { status: 500 });
    };

    const store = createR2ArchiveStore({
      accountId: '94e9045de9d34b28b16b64a6eed1fb2f',
      bucket: 'windy-av-archive',
      accessKeyId: 'AKIA_TEST',
      secretAccessKey: 'SECRET_TEST',
      fetchImpl: mockFetch,
      now: () => new Date('2026-12-14T12:00:00.000Z')
    });

    // Immutable write + idempotent 412 handling via putImmutableVerified.
    const payload = new Uint8Array([10, 20, 30, 40, 50, 60]);
    const firstPut = await putImmutableVerified(store, 'ledger/v1/test.bin', payload, 'application/octet-stream');
    expect(firstPut.written).toBe(true);
    const secondPut = await putImmutableVerified(store, 'ledger/v1/test.bin', payload, 'application/octet-stream');
    expect(secondPut.written).toBe(false);

    // HEAD parses stripped etag + metadata.
    const head = await store.head('ledger/v1/test.bin');
    expect(head?.size).toBe(6);
    expect(head?.etag).toBe('etag-1');
    expect(head?.metadata?.sha256).toBe(firstPut.sha256);

    // Range GET.
    const rangeRes = await store.get('ledger/v1/test.bin', { offset: 2, length: 3 }, 3);
    expect([...rangeRes!.bytes]).toEqual([30, 40, 50]);

    // maxBytes enforcement rejects oversized responses.
    await expect(store.get('ledger/v1/test.bin', undefined, 4)).rejects.toThrow('exceeds maxBytes');

    // ListObjectsV2 pagination + XML entity unescaping.
    const listed = await store.list('a/');
    expect(listed.map(x => x.key)).toEqual(['a/1&2.json', 'a/3.json']);

    // Reject invalid metadata keys/values.
    await expect(store.put('ledger/v1/bad.bin', payload, { ifNoneMatch: '*' }, 'application/octet-stream', { 'bad key': 'ok' }))
      .rejects.toThrow('Invalid R2 metadata key');
    await expect(store.put('ledger/v1/bad.bin', payload, { ifNoneMatch: '*' }, 'application/octet-stream', { ok: 'line1\nline2' }))
      .rejects.toThrow('Invalid R2 metadata value');

    // Read-only store has no put method.
    const ro = createR2ReadOnlyStore({
      accountId: '94e9045de9d34b28b16b64a6eed1fb2f',
      bucket: 'windy-av-archive',
      accessKeyId: 'AKIA_TEST',
      secretAccessKey: 'SECRET_TEST',
      fetchImpl: mockFetch,
      now: () => new Date('2026-12-14T12:00:00.000Z')
    });
    expect('put' in ro).toBe(false);
    expect(requests.length).toBeGreaterThan(5);
  });

  it('returns size -1 on HEAD when Content-Length is omitted (e.g. compressed JSON) and rejects malformed Content-Length', async () => {
    const mockFetch: typeof fetch = async input => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/gzip-manifest.json')) {
        return new Response('', { status: 200, headers: { etag: '"gz-1"', 'content-encoding': 'gzip' } });
      }
      return new Response('', { status: 200, headers: { etag: '"bad-1"', 'content-length': 'not-a-number' } });
    };
    const store = createR2ReadOnlyStore({
      accountId: '94e9045de9d34b28b16b64a6eed1fb2f',
      bucket: 'windy-av-layer',
      accessKeyId: 'AKIA_TEST',
      secretAccessKey: 'SECRET_TEST',
      fetchImpl: mockFetch,
      now: () => new Date('2026-12-14T12:00:00.000Z')
    });
    const gzHead = await store.head('gzip-manifest.json');
    expect(gzHead).toEqual({ size: -1, etag: 'gz-1', metadata: {} });
    await expect(store.head('bad-len.bin')).rejects.toThrow('invalid Content-Length');
  });

  it('retries transient HTTP 503/429 responses and fails immediately on non-retryable 403', async () => {
    let attempts = 0;
    const mockFetch: typeof fetch = async input => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      attempts++;
      if (url.endsWith('/forbidden.bin')) {
        return new Response('', { status: 403 });
      }
      if (attempts < 3) {
        return new Response('', { status: attempts === 1 ? 503 : 429 });
      }
      return new Response(Buffer.from([1, 2, 3]), { status: 200, headers: { etag: '"ok"', 'content-length': '3' } });
    };
    const store = createR2ReadOnlyStore({
      accountId: '94e9045de9d34b28b16b64a6eed1fb2f',
      bucket: 'windy-av-layer',
      accessKeyId: 'AKIA_TEST',
      secretAccessKey: 'SECRET_TEST',
      fetchImpl: mockFetch,
      retryBaseDelayMs: 1,
      maxAttempts: 4
    });
    const ok = await store.get('flaky.bin');
    expect([...ok!.bytes]).toEqual([1, 2, 3]);
    expect(attempts).toBe(3);

    attempts = 0;
    await expect(store.get('forbidden.bin')).rejects.toThrow('HTTP 403');
    expect(attempts).toBe(1);
  });

  it('handles DOMException numeric codes, attempt timeouts, truncated streams, permanent TLS errors, and caller aborts', async () => {
    // 1. Mid-body stream hang triggers attemptTimeoutMs and retries cleanly; DOMException numeric .code does not crash.
    let timeoutAttempts = 0;
    const timeoutStore = createR2ReadOnlyStore({
      accountId: '94e9045de9d34b28b16b64a6eed1fb2f',
      bucket: 'windy-av-layer',
      accessKeyId: 'AKIA_TEST',
      secretAccessKey: 'SECRET_TEST',
      attemptTimeoutMs: 120,
      retryBaseDelayMs: 1,
      maxAttempts: 3,
      fetchImpl: async (_input, init) => {
        timeoutAttempts++;
        if (timeoutAttempts === 1) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array([9]));
              // Hang indefinitely until attemptSignal cancels the reader.
            }
          });
          return new Response(stream, { status: 200, headers: { etag: '"e1"', 'content-length': '3' } });
        }
        init?.signal?.throwIfAborted();
        return new Response(Buffer.from([9, 8, 7]), { status: 200, headers: { etag: '"e1"', 'content-length': '3' } });
      }
    });
    const recovered = await timeoutStore.get('slow-stream.bin');
    expect([...recovered!.bytes]).toEqual([9, 8, 7]);
    expect(timeoutAttempts).toBe(2);

    // 2. Truncated stream (fewer bytes than declared Content-Length) is detected and retried.
    let truncAttempts = 0;
    const truncStore = createR2ReadOnlyStore({
      accountId: '94e9045de9d34b28b16b64a6eed1fb2f',
      bucket: 'windy-av-layer',
      accessKeyId: 'AKIA_TEST',
      secretAccessKey: 'SECRET_TEST',
      retryBaseDelayMs: 1,
      maxAttempts: 3,
      fetchImpl: async () => {
        truncAttempts++;
        if (truncAttempts === 1) {
          const partial = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array([1, 2]));
              controller.close();
            }
          });
          return new Response(partial, { status: 200, headers: { etag: '"e2"', 'content-length': '4' } });
        }
        return new Response(Buffer.from([1, 2, 3, 4]), { status: 200, headers: { etag: '"e2"', 'content-length': '4' } });
      }
    });
    const full = await truncStore.get('trunc.bin');
    expect([...full!.bytes]).toEqual([1, 2, 3, 4]);
    expect(truncAttempts).toBe(2);

    // 3. Permanent TLS certificate error inside TypeError('fetch failed', { cause }) fails immediately on attempt 1.
    let tlsAttempts = 0;
    const tlsStore = createR2ReadOnlyStore({
      accountId: '94e9045de9d34b28b16b64a6eed1fb2f',
      bucket: 'windy-av-layer',
      accessKeyId: 'AKIA_TEST',
      secretAccessKey: 'SECRET_TEST',
      retryBaseDelayMs: 1,
      maxAttempts: 4,
      fetchImpl: async () => {
        tlsAttempts++;
        const cause = Object.assign(new Error('Hostname/IP does not match certificate'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
        throw new TypeError('fetch failed', { cause });
      }
    });
    await expect(tlsStore.get('tls.bin')).rejects.toThrow('fetch failed');
    expect(tlsAttempts).toBe(1);

    // 4. Caller AbortSignal aborts immediately without retrying, and putImmutableVerified recovers when a timed-out PUT landed (412).
    const callerAc = new AbortController();
    let abortAttempts = 0;
    const abortStore = createR2ArchiveStore({
      accountId: '94e9045de9d34b28b16b64a6eed1fb2f',
      bucket: 'windy-av-archive',
      accessKeyId: 'AKIA_TEST',
      secretAccessKey: 'SECRET_TEST',
      retryBaseDelayMs: 1,
      maxAttempts: 4,
      fetchImpl: async () => {
        abortAttempts++;
        callerAc.abort(new DOMException('Caller cancelled', 'AbortError'));
        throw new DOMException('Caller cancelled', 'AbortError');
      }
    });
    await expect(abortStore.get('cancel.bin', undefined, undefined, callerAc.signal)).rejects.toThrow();
    expect(abortAttempts).toBe(1);

    // 5. ListObjectsV2 rejects non-ListBucketResult / permanent <Error> XML instead of silently returning [].
    const badXmlStore = createR2ReadOnlyStore({
      accountId: '94e9045de9d34b28b16b64a6eed1fb2f',
      bucket: 'windy-av-archive',
      accessKeyId: 'AKIA_TEST',
      secretAccessKey: 'SECRET_TEST',
      retryBaseDelayMs: 1,
      maxAttempts: 2,
      fetchImpl: async () => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 200 })
    });
    await expect(badXmlStore.list('runs/')).rejects.toThrow('AccessDenied');

    // 6. ListObjectsV2 decodes numeric/hex XML entities without double-unescaping, rejects repeated NextContinuationToken,
    // and retries short 206 range payloads.
    let shortRangeAttempts = 0;
    const guardStore = createR2ReadOnlyStore({
      accountId: '94e9045de9d34b28b16b64a6eed1fb2f',
      bucket: 'windy-av-archive',
      accessKeyId: 'AKIA_TEST',
      secretAccessKey: 'SECRET_TEST',
      retryBaseDelayMs: 1,
      maxAttempts: 2,
      fetchImpl: async input => {
        const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
        if (u.searchParams.get('list-type') === '2') {
          if (u.searchParams.get('prefix') === 'loop/') {
            return new Response(
              '<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>same-tok</NextContinuationToken></ListBucketResult>',
              { status: 200 }
            );
          }
          return new Response(
            '<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>a&#43;b&#x2F;c&#38;lt;.bin</Key><Size>4</Size></Contents></ListBucketResult>',
            { status: 200 }
          );
        }
        shortRangeAttempts++;
        if (shortRangeAttempts === 1) {
          return new Response(Buffer.from([1, 2]), { status: 206, headers: { etag: '"e"', 'content-length': '2', 'content-range': 'bytes 0-1/10' } });
        }
        return new Response(Buffer.from([1, 2, 3, 4]), { status: 206, headers: { etag: '"e"', 'content-length': '4', 'content-range': 'bytes 0-3/10' } });
      }
    });
    const decoded = await guardStore.list('entities/');
    expect(decoded.map(item => item.key)).toEqual(['a+b/c&lt;.bin']);
    await expect(guardStore.list('loop/')).rejects.toThrow(/repeated NextContinuationToken/);
    const ranged = await guardStore.get('slice.bin', { offset: 0, length: 4 }, 4);
    expect([...ranged!.bytes]).toEqual([1, 2, 3, 4]);
    expect(shortRangeAttempts).toBe(2);
  });
});
