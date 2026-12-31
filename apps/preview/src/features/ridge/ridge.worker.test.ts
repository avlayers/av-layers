import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { STABLE_NONE, STABLE_UNKNOWN } from '@av/contracts/wind-data';
import { LATTICE, STABLE_LOST } from './ridge-rules';
import type { RidgeBytes, RidgeJob, RidgeReply } from './ridge.worker';

function tile(east = 6) {
  const n = LATTICE ** 2;
  const wind = { u: new Float32Array(n).fill(east), v: new Float32Array(n), gust: new Float32Array(n), stable: new Uint8Array(n).fill(STABLE_NONE), night: new Uint8Array(n) };
  return { x: 0, y: 368, drawX: 0, drawY: 0, wind };
}

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function harness(apiBase: string | boolean = true) {
  vi.stubEnv('AV_API_BASE', typeof apiBase === 'string' ? apiBase : apiBase ? 'https://api.windmark.app' : 'https://api.test');
  vi.resetModules();
  const terrain = await import('./ridge-tile');
  const all = new Uint8Array(1024 ** 2 / 8).fill(255);
  const fine = new Uint8Array(2048 ** 2 / 8).fill(255);
  vi.spyOn(terrain, 'readRidgeManifest').mockImplementation(async (_, detail) => detail
    ? { built: fine, stored: fine } : { built: all, stored: all });
  const golden = await terrain.decodeRidgeTile(readFileSync(new URL('../../../../batch/src/ridge/golden.ridge', import.meta.url)));
  vi.spyOn(terrain, 'decodeRidgeTile').mockResolvedValue(golden);
  vi.spyOn(terrain, 'decodeDetail').mockImplementation(async (_, at) => ({ ...at, step: 0.01, east: golden.east, north: golden.north }));
  const reads: string[] = [];
  let nextId = 0, finish: (reply: RidgeReply) => void;
  const thread = {
    keep: 1, fail: '',
    onmessage(_event: { data: RidgeJob | RidgeBytes }) {},
    postMessage(reply: RidgeReply) {
      if (!reply.read) return finish(reply);
      reads.push(reply.read);
      const bytes = reply.read === thread.fail ? undefined : new ArrayBuffer(1);
      thread.onmessage({ data: { id: reply.id, path: reply.read, bytes, keep: thread.keep } });
    }
  };
  vi.stubGlobal('self', thread);
  await import('./ridge.worker');
  const render = (spare?: number, tiles = [tile()], z = 10, options: Partial<RidgeJob> = {}) => new Promise<RidgeReply>(resolve => {
    finish = resolve;
    thread.onmessage({ data: { id: ++nextId, z, width: 8, height: 8, ramp: new Uint8Array(1024), rampTopMps: 5, tiles, spare, ...options } });
  });
  const refine = (tiles: ReturnType<typeof tile>[]) => render(0, tiles, 11, { detail: true });
  return { thread, render, reads, all, fine, refine };
}

it('warms only while the visible terrain and the new wind’s upwind ring fit in decoded tiles', async () => {
  const { thread, render, reads } = await harness();
  expect(await render(0)).toEqual({ id: 1, terrainReady: false });
  expect(reads).toEqual([]);
  expect(await render()).toMatchObject({ image: { width: 8 }, partial: false, terrainReady: false });
  expect(reads).toEqual(['manifest', '10/1023/368', '10/0/368']);
  expect(await render(0)).toEqual({ id: 3, terrainReady: false });
  expect(reads).toHaveLength(3);

  thread.keep = 2;
  const selected = await render();
  expect(selected.terrainReady).toBe(true);
  expect(reads).toHaveLength(4);
  expect(await render(0)).toMatchObject({ image: selected.image, terrainReady: true });
  expect(await render(0, [tile(-6)])).toEqual({ id: 6, terrainReady: false });
  expect(reads).toHaveLength(4);
  expect(await render(1, [tile(-6)])).toMatchObject({ partial: true, terrainReady: false });
  expect(await render(0)).toMatchObject({ image: selected.image, terrainReady: true });
  thread.keep = 3;
  expect(await render(1, [tile(-6)])).toMatchObject({ partial: false, terrainReady: true });
  expect(reads.slice(4)).toEqual(['10/1/368', '10/1/368']);
});

it('reads a failed tile shared across terrain groups once and retries it on the next job', async () => {
  const { thread, render, reads } = await harness();
  // Two z9 tiles with wind from all sides need 16 response tiles apiece, including a shared strip.
  const { wind } = tile();
  wind.v.fill(6);
  wind.u[0] = wind.v[0] = -6;
  const tiles = [0, 1].map(x => ({ x, y: 184, drawX: x * 512 - 508, drawY: 0, wind }));
  thread.keep = 24;
  thread.fail = '10/1/368';
  expect(await render(undefined, tiles, 9)).toMatchObject({ image: { width: 8 }, partial: true, terrainReady: false });
  expect(reads.filter(path => path === thread.fail)).toHaveLength(1);
  reads.length = 0;
  thread.fail = '';
  expect(await render(undefined, tiles, 9)).toMatchObject({ partial: false, terrainReady: true });
  expect(reads).toEqual(['10/1/368']);
});

it('retains both resolutions after filling all 64 slots and panning across the antimeridian', async () => {
  const { thread, render, reads, refine } = await harness();
  thread.keep = 64;
  await render(undefined, Array.from({ length: 64 }, (_, i) => ({ ...tile(3), x: i + 1 })));
  expect(reads).toHaveLength(65);
  reads.length = 0;
  const view = [2047, 0].map((x, i) => ({ ...tile(), x, y: 736, drawX: i * 512 - 508 }));
  const base = await render(undefined, view, 11);
  expect(base.refine).toBe(true);
  expect(reads).toEqual(['10/1023/368', '10/0/368']);
  const detail = await refine(view);
  expect(detail).toMatchObject({ terrainReady: true, detail: true });
  expect(detail.refine).toBeUndefined();
  expect(reads.slice(2)).toEqual(['manifest', '11/2047/736', '11/0/736']);
  reads.length = 0;
  expect(await render(0, view, 11)).toMatchObject({ image: detail.image, detail: true });
  expect(reads).toEqual([]);
});

it('refines the original wind after a different foreground hour', async () => {
  const { thread, render, refine } = await harness();
  thread.keep = 2;
  const view = (u: number) => [{ ...tile(u), x: 201, y: 736, drawX: -86, drawY: -310 }];
  const strong = await render(undefined, view(12), 11);
  const light = await render(undefined, view(3), 11);
  expect(strong.refine).toBe(true);
  expect(light.refine).toBe(true);
  expect(strong.image).not.toEqual(light.image);
  expect(await refine(view(12))).toMatchObject({ detail: true, image: strong.image });
});

it('refines a warm day after night and reuses its child after the wind turns', async () => {
  const { thread, render, reads, refine } = await harness();
  thread.keep = 3;
  const night = [{ ...tile(-6), y: 736 }], day = [{ ...tile(-6), y: 736 }];
  night[0]!.wind.night.fill(1);
  expect((await render(undefined, night, 11)).refine).toBeUndefined();
  expect(await render(0, day, 11)).toMatchObject({ detail: false, terrainReady: true, refine: true });
  expect((await render(undefined, night, 11)).refine).toBeUndefined();
  expect(await refine(day)).toMatchObject({ detail: true });
  expect(reads).toEqual(['manifest', '10/0/368', 'manifest', '11/0/736']);
  reads.length = 0;
  const reversed = [{ ...tile(), y: 736 }];
  expect(await render(1, reversed, 11)).toMatchObject({ detail: false, terrainReady: true, refine: true });
  expect(await refine(reversed)).toMatchObject({ detail: true });
  expect(await render(0, night, 11)).toMatchObject({ detail: false });
  expect(reads).toEqual(['10/1023/368']);
});

it.each([{ onLine: false }, { connection: { saveData: true } }, { connection: { effectiveType: '2g' } }])(
  'reuses only complete cached detail for the map and its pin on %o', async nav => {
    const { thread, render, reads, refine } = await harness();
    thread.keep = 5;
    const view = [0, 1].map(x => ({ ...tile(), x, y: 736 }));
    const pin = { width: 1, height: 1, sampleIndex: 0 }, at = [view[0]!];
    expect((await render(undefined, at, 11, { ...pin, detail: true })).image).toBeUndefined();
    expect(reads).toEqual([]);
    const coarse = await render(undefined, at, 11, pin);
    expect(coarse.detail).toBe(false);
    expect(coarse.refine).toBeUndefined();
    expect((await render(undefined, view, 11)).refine).toBe(true);
    const detailed = await refine(view);
    expect(detailed.detail).toBe(true);
    reads.length = 0;
    vi.stubGlobal('navigator', nav);
    expect(await render(undefined, view, 11)).toMatchObject({ image: detailed.image, detail: true });
    expect(await render(undefined, at, 11, pin)).toMatchObject({ detail: false });
    expect(await render(undefined, at, 11, { ...pin, detail: true })).toMatchObject({ detail: true });
    const missing = [{ ...tile(), x: 2047, y: 736 }];
    expect((await render(undefined, missing, 11, { ...pin, detail: true })).image).toBeUndefined();
    expect((await refine([...view, ...missing])).image).toBeUndefined();
    expect(await render(undefined, [...view, ...missing], 11)).toMatchObject({ detail: false });
    at[0]!.wind.stable[0] = STABLE_UNKNOWN;
    expect((await render(undefined, at, 11, { ...pin, detail: true })).image).toBeUndefined();
    expect(reads).toEqual([]);
  }
);

it('checks the connection again after the detail manifest and before requesting children', async () => {
  const { thread, render, reads, refine } = await harness();
  thread.keep = 3;
  const view = [{ ...tile(), y: 736 }];
  expect((await render(undefined, view, 11)).refine).toBe(true);
  const post = thread.postMessage;
  thread.postMessage = reply => {
    if (reply.read === 'manifest') vi.stubGlobal('navigator', { onLine: false });
    post(reply);
  };
  reads.length = 0;
  expect((await refine(view)).image).toBeUndefined();
  expect(reads).toEqual(['manifest']);
});

it.each(['unbuilt', 'failed', 'weather', 'lost', 'unknown', 'night', 'large', '3g', 'offline', 'saveData', '2g', 'staging'])('omits optional reads for %s', async cause => {
  const { thread, render, reads, all } = await harness(cause !== 'staging');
  thread.keep = 64;
  if (cause === 'unbuilt') all[(368 * 1024 + 1023) >> 3]! &= 127;
  if (cause === 'failed') thread.fail = '10/1023/368';
  vi.stubGlobal('navigator', { onLine: cause !== 'offline', connection: { effectiveType: cause, saveData: cause === 'saveData' } });
  const count = cause === 'large' ? 17 : cause === '3g' ? 5 : 1;
  const tiles = Array.from({ length: count }, (_, x) => ({ ...tile(), x, y: 736 }));
  if (cause === 'night') tiles[0]!.wind.night.fill(1);
  if (cause === 'lost') tiles[0]!.wind.stable[0] = STABLE_LOST;
  if (cause === 'unknown') tiles[0]!.wind.stable[0] = STABLE_UNKNOWN;
  if (cause === 'weather') tiles[0]!.wind.gust[0] = NaN;
  const base = await render(undefined, tiles, 11);
  expect(base.image).toBeDefined();
  expect(base.refine).toBeUndefined();
  expect(reads.every(path => path === 'manifest' || path.startsWith('10/'))).toBe(true);
});

it.each(['budget', 'manifest', 'tile'] as const)('rejects the entire upgrade when one dependency fails at %s', async cause => {
  const { thread, render, reads, fine, refine } = await harness();
  thread.keep = cause === 'budget' ? 3 : 4;
  const view = [0, 1].map(x => ({ ...tile(), x, y: 736 }));
  if (cause === 'manifest') fine[(736 * 2048) >> 3]! &= ~2;
  if (cause === 'tile') thread.fail = '11/1/736';
  const base = await render(undefined, view, 11);
  expect(base.refine).toBe(true);
  reads.length = 0;
  expect((await refine(view)).image).toBeUndefined();
  expect(reads).toEqual(cause === 'budget' ? [] : cause === 'manifest' ? ['manifest'] : ['manifest', '11/0/736', '11/1/736']);
  reads.length = 0;
  expect(await render(0, view, 11)).toMatchObject({ image: base.image, detail: false });
  expect(reads).toEqual([]);
});

it.each(['https://api.windmark.app', 'https://windy-av-api-production.jdorrance.workers.dev'])('enables fine ridge detail for production host %s', async apiBase => {
  const { thread, render, refine } = await harness(apiBase);
  thread.keep = 3;
  const view = [{ ...tile(), y: 736 }];
  expect((await render(undefined, view, 11)).refine).toBe(true);
  expect(await refine(view)).toMatchObject({ terrainReady: true, detail: true });
});
