import { afterEach, expect, it, vi } from 'vitest';
import { onFakeClock } from '~tests/fakeable-delay.js';
import { RetryableHttpError, waitRetryAfter } from './retriable.js';

vi.mock('node:timers/promises', async original => ({ ...await original(), setTimeout: (await import('~tests/fakeable-delay.js')).fakeableSetTimeout }));
afterEach(() => { vi.useRealTimers(); });

const busy = (retryAfter?: string) => new RetryableHttpError('HTTP 503', new Response(null, { status: 503, headers: retryAfter ? { 'retry-after': retryAfter } : {} }));

it('reads Retry-After as seconds or an HTTP date, and anything else as no wait', () => {
  vi.useFakeTimers({ now: Date.parse('2026-12-31T12:00:00Z'), toFake: ['Date'] });
  expect([busy('30'), busy(' 2 '), busy('Thu, 31 Dec 2026 12:00:45 GMT'), busy('Thu, 31 Dec 2026 11:00:00 GMT'), busy('soon'), busy('-1'), busy()]
    .map(error => error.retryAfterMs)).toEqual([30_000, 2_000, 45_000, 0, 0, 0, 0]);
});

it('waits the rest of Retry-After beyond the backoff, at most a minute and the time left', async () => {
  const waited = (error: unknown, retryDelay: number, remainingMs?: number, retriesLeft = 1) => onFakeClock(async () => {
    const started = Date.now();
    await waitRetryAfter({ error, retryDelay, retriesLeft }, { remainingMs });
    return Date.now() - started;
  });
  expect(await waited(busy('30'), 1_000)).toBe(29_000);
  expect(await waited(busy('600'), 0)).toBe(60_000);
  expect(await waited(busy('30'), 0, 10_000)).toBe(10_000);
  expect(await waited(busy('30'), 40_000)).toBe(0);
  expect(await waited(busy('30'), 0, undefined, 0)).toBe(0);
  expect(await waited(new Error('HTTP 503'), 0)).toBe(0);
});
