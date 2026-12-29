import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as contracts from '@av/contracts';
import { encodeLaunchFile } from '@av/contracts/launch-file';
import { encodeXcFile, XC_POLARS } from '@av/contracts/xc-file';
import { launchTile } from '../src/launches';
import { StorageUnavailableError } from '../src/resources';
import { xcTile } from '../src/xc';
import { bodyOf, sha256Hex, waitContext } from './api-env';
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
