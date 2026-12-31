import { waitFor } from '~tests/wait-for.js';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { writeImmutable, verifyObjectReceipts, verifyPrefixReceipts, type ObjectReceipt } from './immutable-upload.js';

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
