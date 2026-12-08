import { expect, it, vi } from 'vitest';
import type { PinnedBuild } from './client-types.ts';
import type { SeriesWarmTarget } from './client-numeric-mosaic.ts';
import { fixtureBuild } from '../../../tests/forecast-fixture.ts';
import { jsonResponse, bytesResponse } from '../../../tests/client-fetch.ts';
import { seriesPlaneBytes, transposeSeriesWindow } from '@av/contracts/wind-series';
import { resetSeriesWarmCache, warmSeriesWindow } from './client-wind-series.ts';

const bounds = [0, 0, 1, 1] as const;

function target(fetchImpl: typeof fetch, seeded = new Map<string, Uint8Array>()): SeriesWarmTarget & { seeded: Map<string, Uint8Array> } {
  return {
    seeded,
    seriesBase: () => 'https://api.test',
    seriesFetch: () => fetchImpl,
    seriesTasks: async () => [{ kind: 'fine', tile: 0, bytes: 20 }],
    hasChunk: (_build, frame, kind, tile) => seeded.has(`${frame}/${kind}/${tile}`),
    seedChunk: (_build, frame, kind, tile, bytes) => { seeded.set(`${frame}/${kind}/${tile}`, bytes.slice()); return true; }
  };
}

const build = (): PinnedBuild => { const pinned = fixtureBuild(); pinned.expiresAtMs = Date.now() + 60_000; return pinned; };

it('untransposes a plane-major window into the per-frame chunk keys and skips a second fill', async () => {
  resetSeriesWarmCache();
  const frames = ['f0', 'f1'], cells = 2, planes = seriesPlaneBytes('fine');
  const first = Uint8Array.from({ length: cells * planes }, (_, i) => i + 1);
  const second = Uint8Array.from({ length: cells * planes }, (_, i) => 100 + i);
  const stored = new Uint8Array(first.length * 2);
  stored.set(first, 0); stored.set(second, first.length);
  const plane = transposeSeriesWindow(stored, 2, planes);
  const fetchImpl = vi.fn<typeof fetch>(async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/series')) return jsonResponse({ frames, kinds: [{ kind: 'fine', chunkBytes: first.length, window: 2, chunks: 1 }] });
    expect(url.searchParams.get('order')).toBe('plane');
    expect(url.searchParams.get('runs')).toBe('fine:0:0');
    return bytesResponse(plane);
  });
  const source = target(fetchImpl), pinned = build();
  await warmSeriesWindow({ source, build: pinned, frames, bounds, metresPerPixel: 1000 });
  expect(source.seeded.get('f0/fine/0')).toEqual(first);
  expect(source.seeded.get('f1/fine/0')).toEqual(second);
  const calls = fetchImpl.mock.calls.length;
  await warmSeriesWindow({ source, build: pinned, frames, bounds, metresPerPixel: 1000 });
  expect(fetchImpl.mock.calls.length).toBe(calls);
});

it('remembers a missing series copy and ignores an aborted fill', async () => {
  resetSeriesWarmCache();
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 404 }));
  const source = target(fetchImpl), pinned = build();
  await warmSeriesWindow({ source, build: pinned, frames: ['f0', 'f1'], bounds, metresPerPixel: 1000 });
  await warmSeriesWindow({ source, build: pinned, frames: ['f0', 'f1'], bounds, metresPerPixel: 1000 });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  resetSeriesWarmCache();
  const aborted = vi.fn<typeof fetch>();
  await expect(warmSeriesWindow({ source: target(aborted), build: pinned, frames: ['f0', 'f1'], bounds, metresPerPixel: 1000, signal: AbortSignal.abort() })).resolves.toBeUndefined();
  expect(aborted).not.toHaveBeenCalled();
});
