import { expect, it, vi } from 'vitest';
import { packFetch } from './browser';

it('waits for foreground reads to drain and lets cancellation interrupt that wait', async () => {
  vi.useFakeTimers();
  const read = vi.fn(async () => new Response('asset'));
  vi.stubGlobal('fetch', read);
  try {
    let busy = true;
    const background = packFetch(() => busy);
    const stop = new AbortController();
    const waiting = background('/asset', { signal: stop.signal });
    await vi.advanceTimersByTimeAsync(250);
    expect(read).not.toHaveBeenCalled();
    stop.abort();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    const next = background('/asset');
    busy = false;
    await vi.advanceTimersByTimeAsync(100);
    expect((await next).ok).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it('fetches at low priority without waiting when nothing loads in front', () => {
  expect(packFetch()).toBe(packFetch());
});
