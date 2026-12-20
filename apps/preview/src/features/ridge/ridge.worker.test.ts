import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { LATTICE } from './ridge-rules';
import type { RidgeBytes, RidgeJob, RidgeReply } from './ridge.worker';

function tile(east = 6) {
  const n = LATTICE ** 2;
  const wind = { u: new Float32Array(n).fill(east), v: new Float32Array(n), gust: new Float32Array(n), stable: new Uint8Array(n), night: new Uint8Array(n) };
  return { x: 0, y: 368, drawX: 0, drawY: 0, wind };
}

async function harness() {
  vi.resetModules();
  const terrain = await import('./ridge-tile');
  const all = new Uint8Array(1024 ** 2 / 8).fill(255);
  vi.spyOn(terrain, 'readRidgeManifest').mockResolvedValue({ built: all, stored: all });
  const golden = await terrain.decodeRidgeTile(readFileSync(new URL('../../../../batch/src/ridge/golden.ridge', import.meta.url)));
  vi.spyOn(terrain, 'decodeRidgeTile').mockResolvedValue(golden);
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
  const render = (spare?: number, tiles = [tile()], z = 10) => new Promise<RidgeReply>(resolve => {
    finish = resolve;
    thread.onmessage({ data: { id: ++nextId, z, width: 8, height: 8, ramp: new Uint8Array(1024), rampTopMps: 5, tiles, spare } });
  });
  return { thread, render, reads };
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
