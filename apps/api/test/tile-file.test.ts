import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as contracts from '@av/contracts';
import { encodeLaunchFile } from '@av/contracts/launch-file';
import { encodeXcFile, XC_POLARS } from '@av/contracts/xc-file';
import { historyTile, launchTile } from '../src/launches';
import { xcTile } from '../src/xc';
import { requestMetrics, r2Object, sha256Hex, waitContext } from './api-env';
import { createV5Fixture, NOW } from './v5-fixture';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it('caps an absent XC file at expiry and remembers an absent launch file for one minute', async () => {
  const { manifest, bucket, get } = createV5Fixture(), { ctx } = waitContext(), signal = new AbortController().signal;
  const m = { ...manifest, expiresAt: new Date(NOW + 30_000).toISOString() };
  const missing = async (ms: number) => {
    vi.setSystemTime(NOW + ms);
    await expect(launchTile(bucket, m, { z: '8', x: '0', y: '0' }, ctx, signal)).rejects.toMatchObject({ code: 'launches-not-ready' });
    await expect(xcTile(bucket, m, { z: '0', x: '0', y: '0' }, ctx, signal)).rejects.toMatchObject({ code: 'xc-not-ready' });
  };
  await missing(0);
  await missing(29_999);
  expect(get).toHaveBeenCalledTimes(2);
  await missing(30_000);
  expect(get.mock.calls.map(([key]) => key.split('/')[0])).toEqual(['launches', 'xc', 'xc']);
});

it.each([
  { kind: 'launch', missing: 'launches-not-ready' },
  { kind: 'kept', missing: 'not-kept' },
  { kind: 'xc', missing: 'xc-not-ready' }
])('admits, reuses and evicts a $kind index with a longer point outlook', async ({ kind, missing }) => {
  const { manifest, bucket, get } = createV5Fixture({ frameHours: [1, 2, 3], mapFrameCount: 2 });
  const { model, buildId } = manifest, metrics = requestMetrics(), ctx = { ...waitContext().ctx, metrics };
  const frames = kind === 'xc' ? ['h001', 'h002'] : ['h001', 'h002', 'h003'];
  const bytes = Uint8Array.of(1, 2), tile = { x: 0, y: 0, bytes, sha256: sha256Hex(bytes) };
  const encode = (header = { model, buildId, frames }) => kind === 'xc'
    ? encodeXcFile({ ...header, polars: XC_POLARS }, [{ ...tile, z: 0 }])
    : encodeLaunchFile({ ...header, sites: 'a1' }, [tile]);
  const valid = encode(), offset = valid.length - bytes.length;
  let file: Uint8Array | undefined;
  get.mockImplementation(async (_key, options) => {
    const { offset, length } = options!.range!;
    return r2Object(file?.slice(offset, offset + length));
  });
  const address = { z: kind === 'xc' ? '0' : '8', x: '0', y: '0' };
  const controller = new AbortController(), until = NOW + 120_000;
  const read = (at = address, signal = controller.signal) => kind === 'kept' ? historyTile(bucket, manifest, until, at, ctx, signal)
    : (kind === 'xc' ? xcTile : launchTile)(bucket, manifest, at, ctx, signal);
  const offsets = () => get.mock.calls.map(([, options]) => options?.range?.offset);

  await expect(read()).rejects.toMatchObject({ status: 404, code: missing });
  file = valid;
  vi.setSystemTime(NOW + 59_999);
  await expect(read()).rejects.toMatchObject({ status: 404, code: missing });
  expect(offsets()).toEqual([0]);
  vi.setSystemTime(NOW + 60_000);

  for (file of [
    valid.slice(0, 3), encode({ model: 'other', buildId, frames }), encode({ model, buildId: 'other', frames }),
    encode({ model, buildId, frames: [...frames].reverse() }),
    encode({ model, buildId, frames: kind === 'xc' ? [...frames, 'h003'] : frames.slice(0, 2) })
  ]) {
    await expect(read()).rejects.toMatchObject({ status: 503, code: 'publication-invalid' });
  }
  expect(offsets()).toEqual([0, 0, 0, 0, 0, 0]);
  get.mockClear();
  file = valid;
  const result = { bytes, sha256: tile.sha256 };
  await expect(read()).resolves.toEqual(result);
  expect(metrics.cacheHits).toBe(1);
  await expect(read()).resolves.toEqual(result);
  expect(metrics.cacheHits).toBe(2);
  await expect(read({ ...address, z: kind === 'xc' ? '5' : '8', x: '1' })).rejects.toMatchObject({
    status: 404, code: kind === 'xc' ? 'no-xc' : 'no-launches'
  });
  expect(offsets()).toEqual([0, offset, offset]);

  for (file of [valid.slice(0, -1), Uint8Array.from(valid, (v, i) => i === offset ? v ^ 1 : v), undefined]) {
    get.mockClear();
    await expect(read()).rejects.toMatchObject(file ? { status: 503, code: 'publication-invalid' } : { status: 404, code: missing });
    file = valid;
    await expect(read()).resolves.toEqual(result);
    expect(offsets()).toEqual([offset, 0, offset]);
  }
  vi.spyOn(contracts, 'sha256Hex').mockImplementationOnce(async input => {
    controller.abort();
    return sha256Hex(input);
  });
  await expect(read()).rejects.toMatchObject({ name: 'AbortError' });
  expect(offsets()).toEqual([offset, 0, offset, offset]);

  get.mockClear();
  vi.setSystemTime(kind === 'kept' ? until : Date.parse(manifest.expiresAt));
  const expired = read(address, new AbortController().signal);
  if (kind === 'kept') await expect(expired).resolves.toEqual(result);
  else await expect(expired).rejects.toMatchObject({ status: 404, code: 'not-retained' });
  expect(offsets()).toEqual([0, offset]);
});
