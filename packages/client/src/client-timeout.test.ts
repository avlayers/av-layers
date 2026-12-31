import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createStallTimeout, MAX_REQUEST_MS, STALL_MS } from './client-timeout.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** A file that arrives in parts, one per interval, and stalls after the last one. */
const inParts =
  (pieces: readonly string[], every: number): typeof fetch =>
  async (_input, init) => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(file) {
        init!.signal!.addEventListener('abort', () => file.error(init!.signal!.reason));
        pieces.forEach((piece, i) => setTimeout(() => file.enqueue(encoder.encode(piece)), every * (i + 1)));
        if (pieces.at(-1) === '.') setTimeout(() => file.close(), every * pieces.length + 1);
      }
    });
    return new Response(body, { headers: { 'content-type': 'text/plain' } });
  };
const slowly = (pieces: readonly string[], every: number, withTimeout = createStallTimeout()) =>
  withTimeout(inParts(pieces, every));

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

it('cancels a trickling download that exceeds maxMs', async () => {
  const upstreamCancel = vi.fn();
  const encoder = new TextEncoder();
  const server: typeof fetch = async () => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        timer = setInterval(() => controller.enqueue(encoder.encode('x')), STALL_MS / 2);
      },
      cancel(reason) {
        clearInterval(timer);
        upstreamCancel(reason);
      }
    });
    return new Response(body, { status: 200 });
  };
  const answer = await createStallTimeout()(server)('https://files.test/trickle');
  const settled = Promise.allSettled([answer.text()]);
  await vi.advanceTimersByTimeAsync(MAX_REQUEST_MS - 10);
  expect(upstreamCancel).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(20);
  expect(await settled).toMatchObject([{ status: 'rejected', reason: { name: 'TimeoutError' } }]);
  expect(upstreamCancel).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('allows a slow trickle past MAX_REQUEST_MS when maxMs is Infinity', async () => {
  const pieces = ['a', 'b', 'c', 'd', 'e', 'f', 'g', '.'];
  const answer = await slowly(pieces, 20_000, createStallTimeout({ stallMs: 30_000, maxMs: Infinity }))(
    'https://files.test/pack'
  );
  const text = answer.text();
  await vi.advanceTimersByTimeAsync(20_000 * pieces.length + 10);
  expect(await text).toBe('abcdefg.');
  expect(vi.getTimerCount()).toBe(0);
});

it('does not eagerly pull before downstream reads, and honors Request.signal', async () => {
  const pulled = vi.fn();
  const server: typeof fetch = async () =>
    new Response(
      new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pulled();
            controller.enqueue(new Uint8Array([1]));
          }
        },
        { highWaterMark: 0 }
      ),
      { status: 404 }
    );
  const answer = await createStallTimeout()(server)('https://files.test/missing');
  expect(pulled).not.toHaveBeenCalled();
  await answer.body!.cancel('discarded');
  expect(pulled).not.toHaveBeenCalled();

  const stop = new AbortController();
  const req = new Request('https://files.test/req', { signal: stop.signal });
  const pending = createStallTimeout()(neverAnswered)(req);
  stop.abort(new Error('request aborted'));
  await expect(pending).rejects.toThrow('request aborted');
  expect(vi.getTimerCount()).toBe(0);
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

it('does not cancel a download that has ended', async () => {
  const signals: AbortSignal[] = [];
  const get = async (server: typeof fetch): Promise<unknown> => {
    const answer = await createStallTimeout()((input, init) => {
      signals.push(init!.signal!);
      return server(input, init);
    })('https://files.test/a');
    return answer.text();
  };
  const whole = get(inParts(['a', '.'], 5));
  const empty = get(async () => new Response(null, { status: 204 }));
  const failed = get(() => Promise.reject(new TypeError('offline')));
  const all = Promise.allSettled([whole, empty, failed]);
  await vi.advanceTimersByTimeAsync(MAX_REQUEST_MS + STALL_MS);
  expect((await all).map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
  expect(signals.map(({ aborted }) => aborted)).toEqual([false, false, false]);
});

it('passes on an empty response, response url, and cancellation', async () => {
  const empty = await createStallTimeout()(async () => new Response(null, { status: 204 }))('https://files.test/sea');
  expect([empty.status, empty.body]).toEqual([204, null]);
  const withUrl = await createStallTimeout()(async () =>
    Object.defineProperty(new Response('ok'), 'url', { value: 'https://files.test/final' })
  )('https://files.test/start');
  expect(withUrl.url).toBe('https://files.test/final');
  expect(await withUrl.text()).toBe('ok');
  const stop = new AbortController();
  const stopped = (await slowly(['a'], 5)('https://files.test/a', { signal: stop.signal })).text();
  stop.abort(new Error('moved on'));
  await expect(stopped).rejects.toThrow('moved on');
});

it('clears the stall timer and cancels upstream when a response body is cancelled (e.g. discarded 404/500)', async () => {
  const upstreamCancel = vi.fn();
  let upstreamSignal!: AbortSignal;
  const server: typeof fetch = async (_input, init) => {
    upstreamSignal = init!.signal!;
    const body = new ReadableStream<Uint8Array>({
      cancel(reason) {
        upstreamCancel(reason);
      }
    });
    return new Response(body, { status: 404 });
  };
  const answer = await createStallTimeout()(server)('https://files.test/missing');
  expect(vi.getTimerCount()).toBeGreaterThan(0);

  await answer.body!.cancel('discarded');
  expect(vi.getTimerCount()).toBe(0);
  expect(upstreamCancel).toHaveBeenCalledWith('discarded');

  await vi.advanceTimersByTimeAsync(MAX_REQUEST_MS + STALL_MS);
  expect(upstreamSignal.aborted).toBe(false);
});

it('clears the stall timer when cancelled mid-stream after reading a chunk', async () => {
  const upstreamCancel = vi.fn();
  const encoder = new TextEncoder();
  const server: typeof fetch = async () => {
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(encoder.encode('first'));
        }
      },
      cancel() {
        upstreamCancel();
      }
    });
    return new Response(body, { status: 200 });
  };
  const answer = await createStallTimeout()(server)('https://files.test/partial');
  const reader = answer.body!.getReader();
  const first = await reader.read();
  expect(first.done).toBe(false);
  expect(vi.getTimerCount()).toBeGreaterThan(0);

  await reader.cancel('done early');
  expect(vi.getTimerCount()).toBe(0);
  expect(upstreamCancel).toHaveBeenCalledTimes(1);
});

it('clears the stall timer on upstream read errors', async () => {
  const server: typeof fetch = async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new TypeError('network reset'));
      }
    });
    return new Response(body, { status: 200 });
  };
  const answer = await createStallTimeout()(server)('https://files.test/broken');
  await expect(answer.text()).rejects.toThrow('network reset');
  expect(vi.getTimerCount()).toBe(0);
});

it('swallows upstream cancel() rejections and still clears stall timers', async () => {
  const server: typeof fetch = async () => {
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        return Promise.reject(new Error('cancel failed'));
      }
    });
    return new Response(body, { status: 500 });
  };
  const answer = await createStallTimeout()(server)('https://files.test/err');
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  await expect(answer.body!.cancel('discarded')).resolves.toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

it('cancels upstream and errors the stream on stall even when upstream ignores init.signal', async () => {
  const upstreamCancel = vi.fn();
  const server: typeof fetch = async () => {
    const body = new ReadableStream<Uint8Array>({
      cancel(reason) {
        upstreamCancel(reason);
      }
    });
    return new Response(body, { status: 200 });
  };
  const answer = await createStallTimeout()(server)('https://files.test/silent-body');
  const reading = answer.text();
  const settled = Promise.allSettled([reading]);
  await vi.advanceTimersByTimeAsync(STALL_MS + 10);
  expect(await settled).toMatchObject([{ status: 'rejected', reason: { name: 'TimeoutError' } }]);
  expect(upstreamCancel).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
