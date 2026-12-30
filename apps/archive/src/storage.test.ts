import { setImmediate } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { verifyArchiveSiblings } from './storage.js';

it.each([0, 1, 8, 9, 2050])('checks %i archive siblings once, keeping eight reads busy behind a slow first response', async count => {
  const keys = Array.from({ length: count }, (_, i) => String(i)), started: string[] = [], finished: string[] = [];
  let peak = 0;
  await verifyArchiveSiblings({ async head(key) {
    if (key === '8') expect(finished).not.toContain('0');
    started.push(key);
    peak = Math.max(peak, started.length - finished.length);
    await setImmediate();
    if (key === '0') await setImmediate();
    finished.push(key);
    return { etag: key, size: -1 };
  } }, keys.map(key => ({ key, bytes: 42 })));
  expect(started).toEqual(keys);
  expect(finished).toHaveLength(count);
  expect(peak).toBe(Math.min(8, count));
});

it.each(['missing', 'abort', 'malformed'])('starts no more archive reads after %s, allowing in-flight reads to settle', async failure => {
  const controller = new AbortController();
  const keys = Array.from({ length: 20 }, (_, i) => String(i));
  let started = 0, finished = 0, release: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const result = verifyArchiveSiblings({ async head(key, signal) {
    expect(signal).toBe(controller.signal);
    started++;
    if (key !== '0') await blocked;
    else await setImmediate();
    finished++;
    if (key === '0') {
      if (failure === 'malformed') throw new Error('malformed HEAD');
      if (failure === 'abort') controller.abort(new Error('abort'));
      return null;
    }
    return { size: 12, etag: key };
  } }, keys, controller.signal);
  await expect(result).rejects.toThrow(failure);
  expect(started - finished).toBe(7);
  release!();
  await setImmediate();
  expect(finished).toBe(8);
  expect(started).toBe(8);
});
