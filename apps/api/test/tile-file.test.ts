import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as contracts from '@av/contracts';
import { encodeLaunchFile } from '@av/contracts/launch-file';
import { encodeXcFile, XC_POLARS } from '@av/contracts/xc-file';
import { launchTile } from '../src/launches';
import { xcTile } from '../src/xc';
import { r2Object, sha256Hex, waitContext } from './api-env';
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

it.each(['launch', 'xc'])('evicts a short %s tile and observes cancellation after digest verification', async kind => {
  const { manifest, bucket, get } = createV5Fixture(), { model, buildId } = manifest, { ctx } = waitContext();
  const header = { model, buildId, frames: manifest.frames.map(frame => frame.id) };
  const bytes = Uint8Array.of(1, 2), tile = { x: 0, y: 0, bytes, sha256: sha256Hex(bytes) };
  const file = kind === 'launch'
    ? encodeLaunchFile({ ...header, sites: 'a1' }, [tile])
    : encodeXcFile({ ...header, polars: XC_POLARS }, [{ ...tile, z: 0 }]);
  let short = true;
  get.mockImplementation(async (_key, options) => {
    const { offset, length } = options!.range!;
    return r2Object(file.slice(offset, offset + length - Number(short)));
  });
  const reader = kind === 'launch' ? launchTile : xcTile;
  const address = { z: kind === 'launch' ? '8' : '0', x: '0', y: '0' };
  const controller = new AbortController();
  const read = () => reader(bucket, manifest, address, ctx, controller.signal);
  await expect(read()).rejects.toMatchObject({ code: 'publication-invalid' });
  short = false;
  await expect(read()).resolves.toEqual({ bytes, sha256: tile.sha256 });
  expect(get.mock.calls.map(([, options]) => options?.range?.offset)).toEqual([0, file.length - 2, 0, file.length - 2]);
  vi.spyOn(contracts, 'sha256Hex').mockImplementationOnce(async input => {
    controller.abort();
    return sha256Hex(input);
  });
  await expect(read()).rejects.toMatchObject({ name: 'AbortError' });
  expect(get).toHaveBeenCalledTimes(5);
});
