import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ForecastCapacityError } from '@av/client';
import { RequestCache } from './requests.ts';

let requests: RequestCache;
let told: ReturnType<typeof vi.fn<() => void>>;
beforeEach(() => {
  vi.useFakeTimers();
  requests = new RequestCache();
  told = vi.fn<() => void>();
  requests.subscribe(told);
});
afterEach(() => {
  vi.useRealTimers();
});

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const HOUR = { wait: 90 };
const broken = async (): Promise<never> => {
  throw new Error('500');
};
function draw<T>(read: () => T): T {
  requests.beginDraw();
  const answer = read();
  requests.endDraw();
  return answer;
}

describe('RequestCache.dispose', () => {
  it('clears pending notify, retry, and scrub-wait timers and fires no callbacks post-dispose', async () => {
    const load = vi.fn(broken);
    draw(() => requests.read('hours', '10', load, HOUR));
    await pass(40);
    /* scrub-wait pause timer active for '11' */
    draw(() => requests.read('hours', '11', async () => '11', HOUR));
    await pass(10);
    /* schedule an explicit pending notify timer as well */
    requests.notify();
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    told.mockClear();
    requests.dispose();
    expect(vi.getTimerCount()).toBe(0);

    /* post-dispose notify, retry, and read schedule zero timers and call zero listeners */
    requests.notify();
    requests.retry();
    requests.read('a', 'after', async () => 1);
    expect(vi.getTimerCount()).toBe(0);

    await pass(120_000);
    expect(told).not.toHaveBeenCalled();
  });

  it('clears the FULL_MS pause timer immediately when disposed during queue-full backoff', async () => {
    const unsent = vi.fn(async () => {
      throw new ForecastCapacityError('queue-full', 'Forecast request queue is full');
    });
    requests.read('a', 'k', unsent);
    await Promise.resolve();
    await Promise.resolve();
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    requests.dispose();
    expect(vi.getTimerCount()).toBe(0);
    await pass(1000);
    expect(unsent).toHaveBeenCalledTimes(1);
  });

  it('ends an in-flight prefetch cleanly as false when disposed', async () => {
    let run = 'old';
    const calls: { done(value: string): void; readonly signal: AbortSignal }[] = [];
    const load = (signal: AbortSignal): Promise<string> =>
      new Promise((done, fail) => {
        calls.push({ done, signal });
        signal.addEventListener('abort', () => fail(signal.reason as Error), { once: true });
      });
    const read = (): unknown =>
      requests.read('a', run, load, {
        repeat: () => read()
      });
    draw(read);
    await pass(20);
    calls[0]!.done('old');
    await pass(20);

    const pending = requests.prefetch(ask => {
      run = 'new';
      ask();
      run = 'old';
    });
    await pass(20);
    expect(calls).toHaveLength(2);

    requests.dispose();
    await expect(pending).resolves.toBe(false);
    expect(calls[1]!.signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('releases ready entry resources once on dispose() and is idempotent', async () => {
    const release = vi.fn();
    draw(() => requests.read('a', 'k', async () => 'leased', { release }));
    await pass(20);
    expect(release).not.toHaveBeenCalled();

    requests.dispose();
    requests.dispose();
    expect(release.mock.calls).toEqual([['leased']]);
  });
});
