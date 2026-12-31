import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as contracts from '@av/contracts';
import { encodeLaunchFile } from '@av/contracts/launch-file';
import { encodeXcFile, XC_POLARS } from '@av/contracts/xc-file';
import { historyTile, launchTile } from '../src/launches';
import { StorageUnavailableError } from '../src/resources';
import { xcTile } from '../src/xc';
import { bodyOf, requestMetrics, sha256Hex, waitContext } from './api-env';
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
    return file ? { size: file.length, body: bodyOf(file.slice(offset, offset + length)) } : null;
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

it.each(['launch', 'xc'])('distinguishes transient truncated %s streams from permanently short stored objects and evicts the index on both', async kind => {
  const { manifest, bucket, get } = createV5Fixture(), { model, buildId } = manifest, { ctx } = waitContext();
  const header = { model, buildId, frames: manifest.frames.map(frame => frame.id) };
  const bytes = Uint8Array.of(1, 2), tile = { x: 0, y: 0, bytes, sha256: sha256Hex(bytes) };
  const file = kind === 'launch'
    ? encodeLaunchFile({ ...header, sites: 'a1' }, [tile])
    : encodeXcFile({ ...header, polars: XC_POLARS }, [{ ...tile, z: 0 }]);
  let mode: 'transient-short' | 'stored-short' | 'normal' = 'transient-short';
  get.mockImplementation(async (_key, options) => {
    const { offset, length } = options!.range!;
    if (offset > 0 && mode === 'transient-short') {
      // Stored object has full size, but the R2 stream drops the final byte in transit.
      return { size: file.length, body: bodyOf(file.slice(offset, offset + length - 1)) };
    }
    if (offset > 0 && mode === 'stored-short') {
      // Stored object itself is shorter than `offset + length`.
      const shortened = file.slice(0, file.length - 1);
      return { size: shortened.length, body: bodyOf(shortened.slice(offset, offset + length)) };
    }
    return { size: file.length, body: bodyOf(file.slice(offset, offset + length)) };
  });
  const reader = kind === 'launch' ? launchTile : xcTile;
  const address = { z: kind === 'launch' ? '8' : '0', x: '0', y: '0' };
  const controller = new AbortController();
  const read = () => reader(bucket, manifest, address, ctx, controller.signal);

  // (a) Transient truncated stream -> retryable StorageUnavailableError + evicts index
  await expect(read()).rejects.toBeInstanceOf(StorageUnavailableError);
  // (b) Permanently short stored object -> non-retryable 503 publication-invalid + evicts index
  mode = 'stored-short';
  await expect(read()).rejects.toMatchObject({ status: 503, code: 'publication-invalid' });
  // Normal read re-fetches index and succeeds
  mode = 'normal';
  await expect(read()).resolves.toEqual({ bytes, sha256: tile.sha256 });
  expect(get.mock.calls.map(([, options]) => options?.range?.offset)).toEqual([0, file.length - 2, 0, file.length - 2, 0, file.length - 2]);
  vi.spyOn(contracts, 'sha256Hex').mockImplementationOnce(async input => {
    controller.abort();
    return sha256Hex(input);
  });
  await expect(read()).rejects.toMatchObject({ name: 'AbortError' });
  expect(get).toHaveBeenCalledTimes(7);
});

it.each(['launch', 'xc'])('treats a truncated %s header read as retryable StorageUnavailableError without caching absent', async kind => {
  const { manifest, bucket, get } = createV5Fixture(), { model, buildId } = manifest, { ctx } = waitContext();
  const header = { model, buildId, frames: manifest.frames.map(frame => frame.id) };
  const bytes = Uint8Array.of(1, 2), tile = { x: 0, y: 0, bytes, sha256: sha256Hex(bytes) };
  const file = kind === 'launch'
    ? encodeLaunchFile({ ...header, sites: 'a1' }, [tile])
    : encodeXcFile({ ...header, polars: XC_POLARS }, [{ ...tile, z: 0 }]);
  let truncateHead = true;
  get.mockImplementation(async (_key, options) => {
    const { offset, length } = options!.range!;
    const slice = file.slice(offset, offset + length);
    const bodyBytes = truncateHead && offset === 0 ? slice.slice(0, Math.max(1, slice.length - 4)) : slice;
    return { size: file.length, body: bodyOf(bodyBytes) };
  });
  const reader = kind === 'launch' ? launchTile : xcTile;
  const address = { z: kind === 'launch' ? '8' : '0', x: '0', y: '0' };
  const signal = new AbortController().signal;
  await expect(reader(bucket, manifest, address, ctx, signal)).rejects.toBeInstanceOf(StorageUnavailableError);
  truncateHead = false;
  await expect(reader(bucket, manifest, address, ctx, signal)).resolves.toEqual({ bytes, sha256: tile.sha256 });
  expect(get.mock.calls.map(([, options]) => options?.range?.offset)).toEqual([0, 0, file.length - 2]);
});
