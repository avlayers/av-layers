import { waitFor } from '~tests/wait-for.js';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { md5Etag, MemoryStorage } from '~tests/memory-storage.js';
import { uploadBounded, writeImmutable, verifyObjectReceipts, verifyPrefixReceipts, type ObjectReceipt } from './immutable-upload.js';
import { sha256 } from './local-file.js';

const waits = vi.hoisted(() => [] as number[]);
vi.mock('node:timers/promises', () => ({ setTimeout: async (ms: number) => { waits.push(ms); } }));

it('returns the upload proof without another HEAD or body read, including on resume', async () => {
  const bytes = Buffer.from('immutable numeric data'), sha256 = createHash('sha256').update(bytes).digest('hex');
  const receipt = { key: 'data', bytes: bytes.length, sha256, etag: `"${createHash('md5').update(bytes).digest('hex')}"` };
  let exists = false;
  const store = {
    head: vi.fn(async () => exists ? { size: bytes.length, etag: receipt.etag, metadata: { sha256 } } : null),
    put: vi.fn(async () => { exists = true; }),
    get: vi.fn(async () => ({ bytes, etag: receipt.etag }))
  };
  expect(await writeImmutable(store, 'data', bytes, { contentType: 'application/octet-stream', expectedSha256: sha256, requireDigestMetadata: true })).toEqual(receipt);
  expect(store.head).toHaveBeenCalledTimes(2);
  expect(store.get).toHaveBeenCalledOnce();
  store.head.mockClear(); store.get.mockClear(); store.put.mockClear();
  expect(await writeImmutable(store, 'data', bytes, { contentType: 'application/octet-stream', expectedSha256: sha256, requireDigestMetadata: true })).toEqual(receipt);
  expect(store.head).toHaveBeenCalledOnce();
  expect(store.get).toHaveBeenCalledExactlyOnceWith('data', { offset: 0, length: bytes.length }, bytes.length, undefined, undefined, { etag: receipt.etag, bytes: bytes.length });
  expect(store.put).not.toHaveBeenCalled();
});

it('checks the expected byte digest before any remote operation', async () => {
  const bytes = Buffer.from('changed local serving data'), store = { head: vi.fn(), get: vi.fn(), put: vi.fn() };
  await expect(writeImmutable(store, 'data', bytes, { contentType: 'application/octet-stream', expectedSha256: 'a'.repeat(64), requireDigestMetadata: true })).rejects.toThrow('Local hash mismatch');
  expect(store.head).not.toHaveBeenCalled(); expect(store.get).not.toHaveBeenCalled(); expect(store.put).not.toHaveBeenCalled();
});

it('still proves every existing remote byte when the expected local digest matches', async () => {
  const bytes = Buffer.from('known local data'), sha256 = createHash('sha256').update(bytes).digest('hex');
  const store = { head: vi.fn(async () => ({ size: bytes.length, etag: 'existing', metadata: { sha256 } })),
    get: vi.fn(async () => ({ bytes: Buffer.alloc(bytes.length), etag: 'existing' })), put: vi.fn() };
  await expect(writeImmutable(store, 'data', bytes, { contentType: 'application/octet-stream', expectedSha256: sha256, requireDigestMetadata: true })).rejects.toThrow('Immutable object hash mismatch');
  expect(store.get).toHaveBeenCalledOnce(); expect(store.put).not.toHaveBeenCalled();
});

const ARTIFACT = Buffer.from('an artifact long enough to exercise a 32-byte tail range'.padEnd(120, '.'));
it('pins the fully computed digest as required immutable metadata', async () => {
  const store = new MemoryStorage(), bytes = Uint8Array.of(1, 2, 3);
  await writeImmutable(store, 'shard', bytes, { contentType: 'application/octet-stream', requireDigestMetadata: true });
  expect(store.objects.get('shard')?.metadata).toEqual({ sha256: sha256(bytes) });
  await expect(writeImmutable(store, 'shard', bytes, { contentType: 'application/octet-stream', requireDigestMetadata: true })).resolves.toMatchObject({ bytes: bytes.byteLength });
  store.objects.get('shard')!.bytes[0] ^= 1;
  await expect(writeImmutable(store, 'shard', bytes, { contentType: 'application/octet-stream', requireDigestMetadata: true })).rejects.toThrow('hash mismatch');
});

it.each([undefined, { sha256: 'f'.repeat(64) }])('rejects missing or mismatched required digest metadata', async metadata => {
  const store = new MemoryStorage(), bytes = Uint8Array.of(1, 2, 3);
  await store.put('shard', bytes, { ifNoneMatch: '*' }, undefined, undefined, metadata);
  await expect(writeImmutable(store, 'shard', bytes, { contentType: 'application/octet-stream', requireDigestMetadata: true })).rejects.toThrow('digest metadata mismatch');
  await expect(writeImmutable(store, 'shard', bytes, { contentType: 'application/octet-stream' })).resolves.toMatchObject({ bytes: bytes.byteLength });
});

it('stops existing-object verification between bounded ranges when cancelled', async () => {
  const store = new MemoryStorage(), bytes = new Uint8Array(8 * 1024 * 1024), signal = new AbortController();
  await store.put('existing', bytes, { ifNoneMatch: '*' });
  const get = store.get.bind(store);
  store.get = async (...args) => { const result = await get(...args); signal.abort(new Error('cancelled proof')); return result; };
  await expect(writeImmutable(store, 'existing', bytes, { contentType: 'application/octet-stream', signal: signal.signal })).rejects.toThrow('cancelled proof');
  expect(store.gets).toHaveLength(1);
});

it('stops an ambiguous immutable upload on cancellation and proves it on resume', async () => {
  const store = new MemoryStorage(), bytes = Buffer.from('an immutable artifact'), controller = new AbortController();
  const put = store.put.bind(store);
  store.put = async (...args) => {
    await put(...args);
    controller.abort(new Error('cancelled upload'));
    throw new Error('response lost after upload');
  };
  await expect(writeImmutable(store, 'artifact', bytes, { contentType: 'application/octet-stream', signal: controller.signal })).rejects.toThrow('cancelled upload');
  expect(store.gets).toHaveLength(0);
  const writes = vi.fn(put); store.put = writes;
  await expect(writeImmutable(store, 'artifact', bytes, { contentType: 'application/octet-stream' })).resolves.toMatchObject({ bytes: bytes.byteLength });
  expect(writes).not.toHaveBeenCalled();
  expect(store.gets).toHaveLength(1);
});

it('bounds resident upload bytes independently of the file count', async () => {
  let active = 0, peak = 0;
  await uploadBounded([{ size: 9 }, { size: 8 }, { size: 2 }, { size: 3 }], 20, async item => {
    active += item.size * 2; peak = Math.max(peak, active);
    await new Promise(resolve => setImmediate(resolve));
    active -= item.size * 2;
  });
  expect(peak).toBeLessThanOrEqual(20);
  expect(active).toBe(0);
});
it.each([[undefined, 4], [1, 1]] as const)('limits concurrent uploads (concurrency %s)', async (concurrency, expected) => {
  const files = Array.from({ length: 8 }, () => ({ size: 1 }));
  let active = 0, peak = 0;
  await uploadBounded(files, 2 * files.length, async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
  }, concurrency);
  expect(peak).toBe(expected);
  expect(active).toBe(0);
});
it('drains active uploads after failure without admitting more files', async () => {
  let started = 0, settled = 0, release!: () => void, fail!: () => void, ready!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const failGate = new Promise<void>(resolve => { fail = resolve; });
  const four = new Promise<void>(resolve => { ready = resolve; });
  const result = uploadBounded(Array.from({ length: 8 }, () => ({ size: 1 })), 16, async () => {
    const index = ++started;
    if (started === 4) ready();
    await (index === 1 ? failGate : gate);
    settled++;
    if (index === 1) throw new Error('pool failure');
  });
  let completed = false;
  void result.then(() => { completed = true; }, () => { completed = true; });
  const rejection = expect(result).rejects.toThrow('pool failure');
  await four;
  fail();
  await new Promise(resolve => setImmediate(resolve));
  expect(completed).toBe(false);
  expect(started).toBe(4);
  release();
  await rejection;
  expect(started).toBe(4);
  expect(settled).toBe(4);
});

const transferDefects: Array<{ name: string; error: string; arrange: (store: MemoryStorage, target: string) => void }> = [
  { name: 'rejects a body corrupted in transit using Content-MD5', error: 'bad Content-MD5', arrange: store => {
    const put = store.put.bind(store);
    store.put = async (key, bytes, condition, contentType, contentMd5) => {
      const body = bytes.slice();
      if (contentMd5) body[0] ^= 1;
      await put(key, body, condition, contentType, contentMd5);
    };
  } },
  { name: 'rejects a mismatching tail even with matching metadata', error: 'tail or ETag mismatch', arrange: store => {
    const get = store.get.bind(store);
    store.get = async (key, range) => {
      const object = await get(key, range);
      return object && range ? { ...object, bytes: new Uint8Array(range.length) } : object;
    };
  } },
  { name: 'rejects an interior change when R2 reports its recomputed single-PUT MD5 ETag', error: 'single-PUT MD5 ETag or size mismatch',
    arrange: (store, target) => {
    const put = store.put.bind(store);
    store.put = async (key, bytes, condition, contentType, contentMd5, metadata) => {
      await put(key, bytes, condition, contentType, contentMd5, metadata);
      if (key !== target) return;
      const object = store.objects.get(key)!, originalTail = object.bytes.slice(-32);
      object.bytes[0] ^= 1;
      expect(object.bytes.slice(-32)).toEqual(originalTail);
      object.etag = md5Etag(object.bytes);
    };
  } },
  { name: 'rejects an object changed between HEAD and tail even when the tail is unchanged', error: 'tail or ETag mismatch', arrange: (store, target) => {
    const get = store.get.bind(store);
    store.get = async (key, range) => {
      if (key === target && range) { const object = store.objects.get(key)!; object.bytes[0] ^= 1; object.etag = md5Etag(object.bytes); }
      return get(key, range);
    };
  } },
  { name: 'rejects a tail response with a different ETag even when its bytes match', error: 'tail or ETag mismatch', arrange: store => {
    const get = store.get.bind(store);
    store.get = async (key, range) => {
      const object = await get(key, range);
      return object && range ? { ...object, etag: '"00000000000000000000000000000000"' } : object;
    };
  } }
];
for (const { name, error, arrange } of transferDefects) it(name, async () => {
  const store = new MemoryStorage();
  arrange(store, 'artifact');
  await expect(writeImmutable(store, 'artifact', ARTIFACT, { contentType: 'application/octet-stream' })).rejects.toThrow(error);
});
it.each(['missing', 'size', 'hash', 'opaque', 'multipart'])('rejects %s artifact metadata after upload', async defect => {
  const store = new MemoryStorage();
  store.headOverride = (_key, result) => {
    if (defect === 'missing') return null;
    if (!result) return null;
    if (defect === 'size') return { ...result, size: result.size + 1 };
    if (defect === 'hash') return { ...result, etag: '"00000000000000000000000000000000"' };
    if (defect === 'multipart') return { ...result, etag: `${result.etag.slice(0, -1)}-2"` };
    return { ...result, etag: 'opaque' };
  };
  await expect(writeImmutable(store, 'artifact', ARTIFACT, { contentType: 'application/octet-stream' })).rejects.toThrow('single-PUT MD5 ETag or size mismatch');
});
it('cannot detect interior corruption when a dishonest backend returns a stale MD5 ETag', async () => {
  const store = new MemoryStorage(), put = store.put.bind(store);
  store.put = async (key, bytes, condition, contentType, contentMd5, metadata) => {
    await put(key, bytes, condition, contentType, contentMd5, metadata);
    store.objects.get(key)!.bytes[0] ^= 1;
  };
  await writeImmutable(store, 'artifact', ARTIFACT, { contentType: 'application/octet-stream' });
  const object = store.objects.get('artifact')!;
  expect(object.etag).not.toBe(md5Etag(object.bytes));
});

const receipts: ObjectReceipt[] = Array.from({ length: 40 }, (_, index) => ({ key: String(index), bytes: 10, sha256: 'a'.repeat(64), etag: 'etag' }));
it('validates the entire receipt set before any storage call', async () => {
  const head = vi.fn(async () => null);
  await expect(verifyObjectReceipts({ head }, [...receipts, receipts[0]!])).rejects.toThrow('Invalid object receipt');
  expect(head).not.toHaveBeenCalled();
});

it('bounds metadata checks to sixteen and drains admitted checks after failure', async () => {
  let release!: () => void, active = 0, peak = 0, settled = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const head = vi.fn(async (key: string) => {
    active++; peak = Math.max(peak, active);
    try {
      if (key === '0') throw new Error('HEAD failed');
      await gate;
      return { size: 10, etag: 'etag', metadata: { sha256: 'a'.repeat(64) } };
    } finally { active--; }
  });
  const result = verifyObjectReceipts({ head }, receipts).catch(error => error).finally(() => { settled = true; });
  await waitFor(() => expect(head).toHaveBeenCalledTimes(16));
  expect(settled).toBe(false);
  expect(peak).toBeLessThanOrEqual(16);
  release();
  expect(await result).toMatchObject({ message: 'HEAD failed' });
  expect(head).toHaveBeenCalledTimes(16);
  expect(active).toBe(0);
});

it('checks every receipt with sixteen HEADs in flight', async () => {
  let release!: () => void, active = 0, peak = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const head = vi.fn(async () => {
    active++; peak = Math.max(peak, active);
    try { await gate; return { size: 10, etag: 'etag', metadata: { sha256: 'a'.repeat(64) } }; } finally { active--; }
  });
  const result = verifyObjectReceipts({ head }, receipts);
  await waitFor(() => expect(head).toHaveBeenCalledTimes(16));
  release();
  await result;
  expect(head).toHaveBeenCalledTimes(receipts.length);
  expect(peak).toBe(16);
});

describe('an R2 conflict on a conditional create with no object behind it', () => {
  const bytes = Buffer.from('field page'), sha256 = createHash('sha256').update(bytes).digest('hex');
  const etag = `"${createHash('md5').update(bytes).digest('hex')}"`;
  // What the GFS 18Z shard logged on 2026-12-10: a 409 whose body is not XML.
  const conflict = (status = 409) => Object.assign(new Error('@aws-sdk XML parse error: unexpected content.'), {
    $metadata: { httpStatusCode: status, attempts: 1 }, $response: { headers: { 'cf-ray': '9a1b-EWR' } }, $responseBodyText: 'x'.repeat(250) });
  const storeFailing = (failures: number, status = 409) => {
    let exists = false, left = failures;
    return {
      head: vi.fn(async () => exists ? { size: bytes.length, etag, metadata: { sha256 } } : null),
      put: vi.fn(async () => { if (left-- > 0) throw conflict(status); exists = true; }),
      get: vi.fn(async () => ({ bytes, etag }))
    };
  };
  const write = (store: ReturnType<typeof storeFailing>) => writeImmutable(store, 'k', bytes, { contentType: 'application/octet-stream', expectedSha256: sha256, requireDigestMetadata: true });

  it.each([409, 412])('sends the create again after %i, backing off', async status => {
    waits.length = 0;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = storeFailing(3, status);
    expect(await write(store)).toEqual({ key: 'k', bytes: bytes.length, sha256, etag });
    expect(store.put).toHaveBeenCalledTimes(4);
    expect(waits).toEqual([1000, 2000, 4000]);
    expect(warn).toHaveBeenLastCalledWith(JSON.stringify({ event: 'r2-conflict-resend', key: 'k', attempt: 3, status, ray: '9a1b-EWR', body: 'x'.repeat(200) }));
    warn.mockRestore();
  });

  it('gives up after five resends, naming the key', async () => {
    waits.length = 0;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = storeFailing(Infinity);
    await expect(write(store)).rejects.toThrow('Immutable PUT conflict (HTTP 409) with no object: k');
    expect(store.put).toHaveBeenCalledTimes(6);
    expect(waits).toEqual([1000, 2000, 4000, 8000, 8000]);
  });

  it('returns the object a competing write created instead of sending again', async () => {
    const store = storeFailing(0);
    store.put.mockImplementationOnce(async () => { await store.put(); throw conflict(); });
    expect(await write(store)).toEqual({ key: 'k', bytes: bytes.length, sha256, etag });
    expect(store.put).toHaveBeenCalledTimes(2);
  });

  it('does not resend after any other failure', async () => {
    const store = storeFailing(1, 500);
    await expect(write(store)).rejects.toThrow('@aws-sdk XML parse error');
    expect(store.put).toHaveBeenCalledOnce();
  });
});

describe('verifyPrefixReceipts', () => {
  const prefix = 'builds/gfs/b1/map-data/';
  const sha = 'a'.repeat(64);
  const sample: ObjectReceipt[] = [
    { key: `${prefix}f003/wind-0.bin`, bytes: 100, sha256: sha, etag: '"e1"' },
    { key: `${prefix}f003/wind-0.idx`, bytes: 32, sha256: sha, etag: '"e2"' }
  ];
  const listedOf = (items: Array<{ key: string; size?: number; etag?: string }>) =>
    items.map(item => ({ ...item, lastModified: new Date(0) }));

  it('validates prefix and receipts before listing', async () => {
    const list = vi.fn(async () => []);
    await expect(verifyPrefixReceipts({ list }, 'builds/gfs/b1/map-data', sample)).rejects.toThrow('Invalid object receipt prefix');
    await expect(verifyPrefixReceipts({ list }, prefix, [...sample, sample[0]!])).rejects.toThrow('Invalid object receipt');
    await expect(verifyPrefixReceipts({ list }, prefix, [{ key: 'builds/gfs/b1/other.bin', bytes: 10, sha256: sha, etag: '"e"' }])).rejects.toThrow('Invalid object receipt');
    expect(list).not.toHaveBeenCalled();
  });

  it('matches keys, sizes and ETags and allows expected extra keys', async () => {
    const list = vi.fn(async () => listedOf([
      { key: `${prefix}layout.json`, size: 50, etag: '"layout"' },
      { key: `${prefix}f003.json`, size: 80, etag: '"frame"' },
      { key: `${prefix}f003/wind-0.bin`, size: 100, etag: '"e1"' },
      { key: `${prefix}f003/wind-0.idx`, size: 32, etag: '"e2"' }
    ]));
    await verifyPrefixReceipts({ list }, prefix, sample, undefined, new Set([`${prefix}layout.json`, `${prefix}f003.json`]));
    expect(list).toHaveBeenCalledExactlyOnceWith(prefix, undefined);
  });

  it('rejects missing keys, wrong sizes, wrong ETags, missing ETags, unexpected extras and duplicates', async () => {
    const base = [
      { key: `${prefix}f003/wind-0.bin`, size: 100, etag: '"e1"' },
      { key: `${prefix}f003/wind-0.idx`, size: 32, etag: '"e2"' }
    ];
    await expect(verifyPrefixReceipts({ list: async () => listedOf([base[0]!]) }, prefix, sample)).rejects.toThrow('Remote object receipt mismatch');
    await expect(verifyPrefixReceipts({ list: async () => listedOf([{ ...base[0]!, size: 99 }, base[1]!]) }, prefix, sample)).rejects.toThrow('Remote object receipt mismatch');
    await expect(verifyPrefixReceipts({ list: async () => listedOf([{ ...base[0]!, etag: '"other"' }, base[1]!]) }, prefix, sample)).rejects.toThrow('Remote object receipt mismatch');
    await expect(verifyPrefixReceipts({ list: async () => listedOf([{ key: base[0]!.key, size: 100 }, base[1]!]) }, prefix, sample)).rejects.toThrow('Remote object receipt mismatch');
    await expect(verifyPrefixReceipts({ list: async () => listedOf([...base, { key: `${prefix}extra.bin`, size: 1, etag: '"x"' }]) }, prefix, sample)).rejects.toThrow('Unexpected remote object');
    await expect(verifyPrefixReceipts({ list: async () => listedOf([...base, base[0]!]) }, prefix, sample)).rejects.toThrow('Invalid remote object listing');
  });
});

describe('a createFirst write sends the PUT first', () => {
  const type = { contentType: 'application/octet-stream', requireDigestMetadata: true, createFirst: true };
  const counted = (store: MemoryStorage) => ({ head: vi.spyOn(store, 'head'), put: vi.spyOn(store, 'put'), get: vi.spyOn(store, 'get') });
  it('costs one request for a new object and sends its sha256 metadata', async () => {
    const store = new MemoryStorage(), calls = counted(store), bytes = Buffer.from('new map object');
    await expect(writeImmutable(store, 'builds/gfs/1/a.bin', bytes, type)).resolves.toEqual({ key: 'builds/gfs/1/a.bin', bytes: bytes.length, sha256: sha256(bytes), etag: md5Etag(bytes) });
    expect([calls.head.mock.calls.length, calls.put.mock.calls.length, calls.get.mock.calls.length]).toEqual([0, 1, 0]);
    expect(calls.put.mock.calls[0]![5]).toEqual({ sha256: sha256(bytes) });
  });
  it('keeps the HEAD first without createFirst and sends no PUT for an existing object', async () => {
    const store = new MemoryStorage(), bytes = Buffer.from('coverage');
    await store.put('coverage/x.bin', bytes, { ifNoneMatch: '*' }, undefined, undefined, { sha256: sha256(bytes) });
    const calls = counted(store);
    await expect(writeImmutable(store, 'coverage/x.bin', bytes, { ...type, createFirst: false })).resolves.toMatchObject({ etag: md5Etag(bytes) });
    expect(calls.put).not.toHaveBeenCalled();
  });
  it('proves an existing identical object by content, then puts the HEAD first for the rest of that store', async () => {
    const store = new MemoryStorage(), bytes = Buffer.from('resumed'), other = Buffer.from('second');
    await store.put('builds/gfs/1/a.bin', bytes, { ifNoneMatch: '*' }, undefined, undefined, { sha256: sha256(bytes) });
    const calls = counted(store);
    await expect(writeImmutable(store, 'builds/gfs/1/a.bin', bytes, type)).resolves.toMatchObject({ sha256: sha256(bytes), etag: md5Etag(bytes) });
    expect(calls.put).toHaveBeenCalledOnce();
    expect(store.gets).toEqual(['builds/gfs/1/a.bin']);
    calls.put.mockClear(); calls.head.mockClear();
    await writeImmutable(store, 'builds/gfs/1/b.bin', other, type);
    expect(calls.head.mock.invocationCallOrder[0]).toBeLessThan(calls.put.mock.invocationCallOrder[0]!);
  });
  it('throws for an existing different object', async () => {
    const store = new MemoryStorage(), bytes = Buffer.from('ours!');
    await store.put('builds/gfs/1/a.bin', Buffer.from('other'), { ifNoneMatch: '*' }, undefined, undefined, { sha256: sha256(bytes) });
    await expect(writeImmutable(store, 'builds/gfs/1/a.bin', bytes, type)).rejects.toThrow('Immutable object hash mismatch');
  });
  it('reconciles a lost PUT response', async () => {
    const store = new MemoryStorage(), bytes = Buffer.from('lost reply'), put = store.put.bind(store);
    store.put = async (...args) => { await put(...args); throw new Error('socket hang up'); };
    await expect(writeImmutable(store, 'builds/gfs/1/a.bin', bytes, type)).resolves.toMatchObject({ sha256: sha256(bytes), etag: md5Etag(bytes) });
  });
  it('throws when the returned ETag is not the local MD5', async () => {
    const store = new MemoryStorage(), put = store.put.bind(store);
    store.put = async (...args) => { await put(...args); return '"00000000000000000000000000000000"'; };
    await expect(writeImmutable(store, 'builds/gfs/1/a.bin', Buffer.from('x'), type)).rejects.toThrow('single-PUT MD5 ETag mismatch');
  });
  it('keeps the HEAD first above 8 MiB', async () => {
    const store = new MemoryStorage(), calls = counted(store);
    await writeImmutable(store, 'builds/gfs/1/big.bin', new Uint8Array(8 * 1024 * 1024 + 1), type);
    expect(calls.head.mock.invocationCallOrder[0]).toBeLessThan(calls.put.mock.invocationCallOrder[0]!);
  });
});
