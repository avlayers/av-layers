import { expect, it, vi } from 'vitest';
import { deferred } from '~tests/client-fetch';
import { ApiClient } from '@av/client';
import { watchWithdrawals } from './device.ts';

it('lets renewal proceed when loading the area module stalls', async () => {
  const held = deferred();
  vi.doMock('./index.ts', async () => {
    await held.promise;
    return {};
  });
  vi.stubGlobal('indexedDB', {});
  vi.stubGlobal('localStorage', { getItem: () => '1' });
  vi.useFakeTimers();
  const life = new AbortController();
  try {
    const api = new ApiClient({ baseUrl: 'https://example.test' });
    const check = watchWithdrawals(api, Date.now, () => true, life.signal)!;
    const done = vi.fn();
    void Promise.resolve(check()).then(done);
    await vi.advanceTimersByTimeAsync(1999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledOnce();
  } finally {
    life.abort();
    held.resolve();
    vi.doUnmock('./index.ts');
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
