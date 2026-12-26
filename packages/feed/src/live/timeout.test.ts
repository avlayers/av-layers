import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createStallTimeout, STALL_MS } from './timeout.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
/** A file that arrives in parts, one per interval, and stalls after the last one. */
function slowly(pieces: readonly string[], every: number, withTimeout = createStallTimeout()) {
  const encoder = new TextEncoder();
  return withTimeout(async (_input, init) => {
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

const neverAnswered: typeof fetch = (_input, init) =>
  new Promise((_, fail) => {
    init!.signal!.addEventListener('abort', () => fail(init!.signal!.reason as Error));
  });

it('allows a slow download', async () => {
  const pieces = ['a', 'b', 'c', '.'];
  const answer = await slowly(pieces, STALL_MS - 1)('https://files.test/a');
  const text = answer.text();
  await vi.advanceTimersByTimeAsync(STALL_MS * pieces.length);
  expect([await text, answer.headers.get('content-type')]).toEqual(['abc.', 'text/plain']);
});
it('cancels a stalled one, before and after its first byte', async () => {
  const halfway = (await slowly(['a'], 5)('https://files.test/a')).text();
  const silent = createStallTimeout()(neverAnswered)('https://files.test/b');
  const failed = Promise.allSettled([halfway, silent]);
  await vi.advanceTimersByTimeAsync(STALL_MS + 10);
  expect(await failed).toMatchObject([{ reason: { name: 'TimeoutError' } }, { reason: { name: 'TimeoutError' } }]);
});
it('waits for one without a byte as long as others get some, which share a weak connection', async () => {
  const withTimeout = createStallTimeout();
  const every = STALL_MS / 2;
  const other = (await slowly(['a', 'b', 'c', '.'], every, withTimeout)('https://files.test/a')).text();
  let isLost = false;
  const silent = withTimeout(neverAnswered)('https://files.test/b').catch(() => {
    isLost = true;
  });
  await vi.advanceTimersByTimeAsync(4 * every + STALL_MS - 10);
  expect([await other, isLost]).toEqual(['abc.', false]);
  await vi.advanceTimersByTimeAsync(20);
  await silent;
  expect(isLost).toBe(true);
});
it('leaves no timer after a download that has ended in any way', async () => {
  const withTimeout = createStallTimeout();
  const stop = new AbortController();
  const cancelled = withTimeout(neverAnswered)('https://files.test/a', { signal: stop.signal }).catch(() => {});
  stop.abort();
  await cancelled;
  await withTimeout(() => Promise.reject(new TypeError('offline')))('https://files.test/b').catch(() => {});
  await withTimeout(async () => new Response(null, { status: 204 }))('https://files.test/c');
  const whole = (await slowly(['a', '.'], 5)('https://files.test/d')).text();
  await vi.advanceTimersByTimeAsync(20);
  await whole;
  expect(vi.getTimerCount()).toBe(0);
});
it('passes on an empty response and cancellation', async () => {
  const empty = await createStallTimeout()(async () => new Response(null, { status: 204 }))('https://files.test/sea');
  expect([empty.status, empty.body]).toEqual([204, null]);
  const stop = new AbortController();
  const stopped = (await slowly(['a'], 5)('https://files.test/a', { signal: stop.signal })).text();
  stop.abort(new Error('moved on'));
  await expect(stopped).rejects.toThrow('moved on');
});
