import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { STALL_MS, withStallTimeout } from './timeout.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
/** A file that comes in pieces, one every so many milliseconds; after the last one it stands still. */
function slowly(pieces: readonly string[], every: number) {
  const encoder = new TextEncoder();
  return withStallTimeout(async (_input, init) => {
    const body = new ReadableStream<Uint8Array>({
      start(file) {
        init!.signal!.addEventListener('abort', () => file.error(init!.signal!.reason));
        pieces.forEach((piece, i) => setTimeout(() => file.enqueue(encoder.encode(piece)), every * (i + 1)));
        if (pieces.at(-1) === '.') setTimeout(() => file.close(), every * pieces.length + 1);
      }
    });
    return new Response(body, { headers: { 'content-type': 'text/plain' } });
  });
}

it('lets a slow file take its time', async () => {
  const pieces = ['a', 'b', 'c', '.'];
  const answer = await slowly(pieces, STALL_MS - 1)('https://files.test/a');
  const text = answer.text();
  await vi.advanceTimersByTimeAsync(STALL_MS * pieces.length);
  expect([await text, answer.headers.get('content-type')]).toEqual(['abc.', 'text/plain']);
});
it('gives up one that stands still, in the middle or before its first byte', async () => {
  const halfway = (await slowly(['a'], 5)('https://files.test/a')).text();
  const silent = withStallTimeout(
    (_input, init) =>
      new Promise((_, fail) => {
        init!.signal!.addEventListener('abort', () => fail(init!.signal!.reason as Error));
      })
  )('https://files.test/b');
  const failed = Promise.allSettled([halfway, silent]);
  await vi.advanceTimersByTimeAsync(STALL_MS + 10);
  expect(await failed).toMatchObject([{ reason: { name: 'TimeoutError' } }, { reason: { name: 'TimeoutError' } }]);
});
it('passes on an empty answer, and the wish to stop', async () => {
  const empty = await withStallTimeout(async () => new Response(null, { status: 204 }))('https://files.test/sea');
  expect([empty.status, empty.body]).toEqual([204, null]);
  const stop = new AbortController();
  const stopped = (await slowly(['a'], 5)('https://files.test/a', { signal: stop.signal })).text();
  stop.abort(new Error('moved on'));
  await expect(stopped).rejects.toThrow('moved on');
});
