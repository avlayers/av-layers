// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reloadOnDeploy } from './deploy-reload';

const pageHtml = (mark: string | null) =>
  mark ? `<!doctype html><html><head><meta name="build-deployment" content="${mark}"></head><body></body></html>` : '<!doctype html><html><head></head><body>Portal</body></html>';

function response(html: string, init: { ok?: boolean; redirected?: boolean } = {}) {
  return { ok: init.ok ?? true, redirected: init.redirected ?? false, text: async () => html };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

describe('reloadOnDeploy', () => {
  let ac: AbortController;
  let reload: ReturnType<typeof vi.fn>;
  let fetchMock: ReturnType<typeof vi.fn>;
  let onLine = true;
  let visibilityState: DocumentVisibilityState = 'visible';

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-31T10:00:00Z'));
    document.head.innerHTML = '<meta name="build-deployment" content="rev-1">';
    sessionStorage.clear();
    ac = new AbortController();
    reload = vi.fn();
    fetchMock = vi.fn(async () => response(pageHtml('rev-1')));
    onLine = true;
    visibilityState = 'visible';
    vi.stubGlobal('location', { reload });
    vi.stubGlobal('fetch', fetchMock);
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => onLine });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibilityState });
  });

  afterEach(() => {
    ac.abort();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    document.head.innerHTML = '';
    sessionStorage.clear();
  });

  it('reloads once on preloadError when the served page is reachable with the same deployment mark, writing URL first', async () => {
    const order: string[] = [];
    reload.mockImplementation(() => order.push('reload'));
    const beforeReload = vi.fn(() => order.push('writeUrl'));
    reloadOnDeploy(ac.signal, () => false, beforeReload);

    window.dispatchEvent(new Event('vite:preloadError'));
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(beforeReload).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['writeUrl', 'reload']);
  });

  it('still reloads if beforeReload throws', async () => {
    const beforeReload = vi.fn(() => { throw new DOMException('SecurityError'); });
    reloadOnDeploy(ac.signal, () => false, beforeReload);

    window.dispatchEvent(new Event('vite:preloadError'));
    await flush();

    expect(beforeReload).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload a second time within 60 s, and reloads again once the gap passes', async () => {
    reloadOnDeploy(ac.signal, () => false);

    window.dispatchEvent(new Event('vite:preloadError'));
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(59_000);
    window.dispatchEvent(new Event('vite:preloadError'));
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2_000);
    window.dispatchEvent(new Event('vite:preloadError'));
    await flush();
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('does not reload while busy, then reloads once free on online or visibilitychange', async () => {
    let busy = true;
    reloadOnDeploy(ac.signal, () => busy);

    window.dispatchEvent(new Event('vite:preloadError'));
    await flush();
    expect(reload).not.toHaveBeenCalled();

    busy = false;
    visibilityState = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(reload).not.toHaveBeenCalled();

    visibilityState = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload when offline or when the served page is unreachable or a captive portal, then recovers on online', async () => {
    reloadOnDeploy(ac.signal, () => false);

    // Offline
    onLine = false;
    window.dispatchEvent(new Event('vite:preloadError'));
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();

    // Online but network error
    onLine = true;
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(reload).not.toHaveBeenCalled();

    // HTTP 503
    fetchMock.mockResolvedValueOnce(response('', { ok: false }));
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(reload).not.toHaveBeenCalled();

    // Redirected
    fetchMock.mockResolvedValueOnce(response(pageHtml('rev-1'), { redirected: true }));
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(reload).not.toHaveBeenCalled();

    // Captive portal without deployment mark
    fetchMock.mockResolvedValueOnce(response(pageHtml(null)));
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(reload).not.toHaveBeenCalled();

    // Server back with same mark
    fetchMock.mockResolvedValueOnce(response(pageHtml('rev-1')));
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('recovers on a subsequent preloadError when the server comes back, and defers if busy flips mid-fetch', async () => {
    let busy = false;
    reloadOnDeploy(ac.signal, () => busy);

    fetchMock.mockRejectedValueOnce(new Error('503'));
    window.dispatchEvent(new Event('vite:preloadError'));
    await flush();
    expect(reload).not.toHaveBeenCalled();

    let resolveFetch!: (value: ReturnType<typeof response>) => void;
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { resolveFetch = resolve; }));
    window.dispatchEvent(new Event('vite:preloadError'));
    busy = true;
    resolveFetch(response(pageHtml('rev-1')));
    await flush();
    expect(reload).not.toHaveBeenCalled();

    busy = false;
    window.dispatchEvent(new Event('vite:preloadError'));
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('ignores online and visibilitychange until a chunk has failed', async () => {
    reloadOnDeploy(ac.signal, () => false);

    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not reload when sessionStorage throws or after abort', async () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); }
    });
    reloadOnDeploy(ac.signal, () => false);

    window.dispatchEvent(new Event('vite:preloadError'));
    await flush();
    expect(reload).not.toHaveBeenCalled();

    // Read-only / quota-exceeded storage: getItem succeeds, setItem throws — must not reload.
    vi.stubGlobal('sessionStorage', {
      getItem: () => null,
      setItem: () => { throw new Error('QuotaExceededError'); }
    });
    window.dispatchEvent(new Event('vite:preloadError'));
    await flush();
    expect(reload).not.toHaveBeenCalled();

    ac.abort();
    vi.unstubAllGlobals();
    vi.stubGlobal('location', { reload });
    vi.stubGlobal('fetch', fetchMock);
    window.dispatchEvent(new Event('vite:preloadError'));
    await flush();
    expect(reload).not.toHaveBeenCalled();
  });
});
