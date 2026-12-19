import { describe, expect, it, vi } from 'vitest';
import { signal } from '@preact/signals';
import { fixtureBuild } from '~tests/forecast-fixture';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { RidgeJob, RidgeReply } from './ridge.worker';

const protocol = vi.hoisted(() => ({ load: null as null | ((request: { url: string }, controller: AbortController) => Promise<{ data: unknown }>) }));
vi.mock('maplibre-gl', () => ({ addProtocol: (_: string, load: typeof protocol.load) => { protocol.load = load; } }));
const { installRidgeField, responseTiles } = await import('./ridge-field');

const N10 = 1024, half = N10 * N10 / 8;
/** A manifest with every tile built and the ones in `stored` stored. */
async function manifest(stored: readonly [number, number][]): Promise<ArrayBuffer> {
  const planes = new Uint8Array(2 * half).fill(255, 0, half);
  for (const [x, y] of stored) planes[half + ((y * N10 + x) >> 3)]! |= 1 << (x & 7);
  const body = new Uint8Array(await new Response(new Blob([planes]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
  const out = new Uint8Array(32 + body.length);
  out.set([65, 86, 82, 77, 1]); out.set(body, 32);
  return out.buffer;
}

function harness(stored: readonly [number, number][]) {
  const build = fixtureBuild(), frames = build.manifest.frames.map(f => f.id);
  const frame = signal<string | null>(frames[0]!), jobs: RidgeJob[] = [];
  let resolveWind: (value: 'ready') => void = () => {};
  const windReady = new Promise<'ready'>(resolve => { resolveWind = resolve; });
  const worker = { postMessage(job: RidgeJob) { jobs.push(job); queueMicrotask(() => worker.onmessage?.({ data: { id: job.id, image: { close() {} } as unknown as ImageBitmap } satisfies RidgeReply } as MessageEvent)); }, onmessage: null as null | ((event: MessageEvent) => void), terminate() {} };
  const map = {
    getBounds: () => ({ getWest: () => -10, getSouth: () => 40, getEast: () => 10, getNorth: () => 50 }), getZoom: () => 10, isStyleLoaded: () => true,
    getSource: () => undefined, addSource() {}, addLayer() {}, getLayer: () => undefined, removeLayer() {}, removeSource() {}, getStyle: () => ({ layers: [] }), on() {}, off() {}
  } as unknown as MapLibreMap;
  const failed: boolean[] = [];
  const stop = installRidgeField({
    map, apiBaseUrl: 'https://api.test', ridgeBuild: 'ridge-v2-test', build: signal(build), frame, active: signal(true),
    wind: { load: () => windReady, loadHeights: async () => {}, sample: () => ({ u: 6, v: 0, status: 'valid' }) } as never,
    field: { load: async () => 'unavailable' } as never,
    ramp: new Uint8Array(1024), rampTopMps: 5, onFailed: value => failed.push(value),
    fetch: (async () => new Response(await manifest(stored))) as typeof fetch, spawn: () => worker as unknown as Worker
  });
  const key = (id: string) => encodeURIComponent(`${build.manifest.buildId}~${id}`);
  const tile = (z: number, x: number, y: number, id = frame.peek()!) => protocol.load!({ url: `av-ridge://${key(id)}/${z}/${x}/${y}` }, new AbortController());
  return { frame, frames, jobs, tile, failed, stop, ready: () => resolveWind('ready') };
}

describe('ridge field', () => {
  it('sends a z9 tile its 2 × 2 response tiles and the ring the wind blows from', async () => {
    // Mid-morning in Japan at the fixture's first hour (00Z), so the lattice is in daylight.
    const test = harness([[896, 404]]);
    const pending = test.tile(9, 448, 202);
    test.ready();
    await pending;
    const job = test.jobs[0]!;
    // A westerly (u > 0): the column west of the tile joins; rows stay.
    expect(job.tiles.map(t => `${t.x}/${t.y}`).sort()).toEqual(['895/404', '895/405', '896/404', '896/405', '897/404', '897/405'].sort());
    expect(job.tiles.find(t => t.x === 896 && t.y === 404)?.state).toBe('stored');
    expect(job.tiles.find(t => t.x === 897 && t.y === 405)?.state).toBe('flat');
    expect(job.base).toBe('https://api.test/v1/terrain/ridge/ridge-v2-test/10');
    test.stop();
  });

  it('draws nothing for a tile whose hour went off screen while it loaded', async () => {
    const test = harness([]);
    const pending = test.tile(10, 512, 340);
    test.frame.value = test.frames[1]!;
    test.ready();
    expect((await pending).data).toBeInstanceOf(ArrayBuffer);
    expect(test.jobs).toHaveLength(0);
    test.stop();
  });

  it('keeps unwrapped columns across the antimeridian', () => {
    const index = { built: new Uint8Array(half).fill(255), stored: new Uint8Array(half) };
    const u = new Float32Array([6]), v = new Float32Array([0]);
    expect(responseTiles(index, 10, 0, 300, { u, v }).map(t => t.x)).toEqual([-1, 0]);
  });
});
