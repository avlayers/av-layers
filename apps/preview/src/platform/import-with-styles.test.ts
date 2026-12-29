// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { importWithStyles } from './import-with-styles';

function appendLink(tag: string): HTMLLinkElement {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.dataset.tag = tag;
  document.head.appendChild(link);
  return link;
}

describe('importWithStyles', () => {
  afterEach(() => {
    document.head.querySelectorAll('link[rel="stylesheet"]').forEach(link => link.remove());
    vi.restoreAllMocks();
  });

  it('isolates concurrent overlapping scopes so pending or errored optional CSS never stalls or fails Gate 1 Windgram', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    let rejectWindgram!: (err: Error) => void;
    let resolveLoupe!: () => void;
    let wgLink!: HTMLLinkElement;
    let loupeLink!: HTMLLinkElement;

    const windgramFirst = importWithStyles(() => {
      wgLink = appendLink('wg-panel');
      return new Promise<string>((_, reject) => { rejectWindgram = reject; });
    }, 'test-concurrent-wg');

    const loupeFirst = importWithStyles(() => {
      loupeLink = appendLink('hour-loupe');
      return new Promise<string>(resolve => { resolveLoupe = () => resolve('loupe-ok'); });
    }, 'test-concurrent-loupe');

    // Windgram fails while hour-loupe's CSS link is still pending in document.head.
    wgLink.dispatchEvent(new Event('error'));
    rejectWindgram(new Error('offline'));
    await expect(windgramFirst).rejects.toThrow('offline');

    // Retrying Windgram must NOT block on hour-loupe's pending link or clone it.
    const windgramRetry = importWithStyles(async () => 'wg-recovered', 'test-concurrent-wg');
    await Promise.resolve();
    const freshWg = document.head.querySelector<HTMLLinkElement>('link[data-tag="wg-panel"]');
    expect(freshWg).not.toBeNull();
    expect(freshWg).not.toBe(wgLink);
    expect(loupeLink.isConnected).toBe(true);
    freshWg!.dispatchEvent(new Event('load'));
    await expect(windgramRetry).resolves.toBe('wg-recovered');

    resolveLoupe();
    await expect(loupeFirst).resolves.toBe('loupe-ok');
  });

  it('serializes concurrent callers in the same scope so a second caller waits for in-flight CSS and does not bypass failures', async () => {
    let rejectFirst!: (err: Error) => void;
    const order: string[] = [];

    const first = importWithStyles(() => {
      order.push('first-start');
      appendLink('shared');
      return new Promise<string>((_, reject) => { rejectFirst = reject; });
    }, 'test-shared');

    const second = importWithStyles(async () => {
      order.push('second-run');
      return 'second-ok';
    }, 'test-shared');

    await Promise.resolve();
    expect(order).toEqual(['first-start']);

    const bad = document.head.querySelector<HTMLLinkElement>('link[data-tag="shared"]')!;
    bad.dispatchEvent(new Event('error'));
    rejectFirst(new Error('offline'));

    await expect(first).rejects.toThrow('offline');
    await new Promise(resolve => setTimeout(resolve, 0));
    const fresh = document.head.querySelector<HTMLLinkElement>('link[data-tag="shared"]');
    expect(fresh).not.toBeNull();
    expect(fresh).not.toBe(bad);
    fresh!.dispatchEvent(new Event('load'));
    await expect(second).resolves.toBe('second-ok');
    expect(order).toEqual(['first-start', 'second-run']);
  });

  it('records all failed CSS links on a multi-CSS Vite preload error, late siblings, and load-without-sheet links without deadlocking', async () => {
    const preExisting = appendLink('existing');
    let firstLink!: HTMLLinkElement;
    let secondLink!: HTMLLinkElement;
    let lateLink!: HTMLLinkElement;
    let emptySheetLink!: HTMLLinkElement;

    await expect(importWithStyles(async () => {
      firstLink = appendLink('css-a');
      secondLink = appendLink('css-b');
      lateLink = appendLink('css-c');
      emptySheetLink = appendLink('css-empty');
      const origGetAttr = firstLink.getAttribute.bind(firstLink);
      vi.spyOn(firstLink, 'getAttribute').mockImplementation(name => name === 'href' ? '/assets/a.css' : origGetAttr(name));
      firstLink.dispatchEvent(new Event('error'));
      secondLink.dispatchEvent(new Event('error'));
      // Simulate captive-portal/bad-MIME link that fired load with sheet === null before rejection.
      emptySheetLink.dispatchEvent(new Event('load'));
      throw new Error('Unable to preload CSS for /assets/a.css');
    }, 'test-multi-css')).rejects.toThrow('Unable to preload CSS for /assets/a.css');

    // Sibling link c.css errors moments after rejection.
    lateLink.dispatchEvent(new Event('error'));

    const retry = importWithStyles(async () => 'multi-recovered', 'test-multi-css');
    await Promise.resolve();

    const freshA = document.head.querySelector<HTMLLinkElement>('link[data-tag="css-a"]');
    const freshB = document.head.querySelector<HTMLLinkElement>('link[data-tag="css-b"]');
    const freshC = document.head.querySelector<HTMLLinkElement>('link[data-tag="css-c"]');
    const freshEmpty = document.head.querySelector<HTMLLinkElement>('link[data-tag="css-empty"]');
    expect(freshA).not.toBeNull();
    expect(freshB).not.toBeNull();
    expect(freshC).not.toBeNull();
    expect(freshEmpty).not.toBeNull();
    expect(freshA).not.toBe(firstLink);
    expect(freshB).not.toBe(secondLink);
    expect(freshC).not.toBe(lateLink);
    expect(freshEmpty).not.toBe(emptySheetLink);
    expect(preExisting.isConnected).toBe(true);

    freshA!.dispatchEvent(new Event('load'));
    freshB!.dispatchEvent(new Event('load'));
    freshC!.dispatchEvent(new Event('load'));
    freshEmpty!.dispatchEvent(new Event('load'));
    await expect(retry).resolves.toBe('multi-recovered');
  });

  it('blocks sharedScopes until a shared dead CSS heals, stays deadlock-free on mutual sharedScopes, and heals on online events', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    let deadChart!: HTMLLinkElement;

    await expect(importWithStyles(async () => {
      deadChart = appendLink('chart-css');
      deadChart.dispatchEvent(new Event('error'));
      throw new Error('Unable to preload CSS for /assets/chart.css');
    }, 'test-guide-ex', ['test-wg-main'])).rejects.toThrow();

    // Gate 1 Windgram declares sharedScopes=['test-guide-ex']: must await healing chart-css before resolving!
    // If that cross-scope retry still errors, replacement stays tracked under origin scope 'test-guide-ex'.
    const wgFail = importWithStyles(async () => 'never', 'test-wg-main', ['test-guide-ex']);
    await Promise.resolve();
    const retryOnce = document.head.querySelector<HTMLLinkElement>('link[data-tag="chart-css"]');
    expect(retryOnce).not.toBeNull();
    expect(retryOnce).not.toBe(deadChart);
    retryOnce!.dispatchEvent(new Event('error'));
    await expect(wgFail).rejects.toThrow('stylesheet');

    // Origin scope 'test-guide-ex' still sees retryOnce and heals it cleanly on its next retry.
    const originRetry = importWithStyles(async () => 'guide-healed', 'test-guide-ex');
    await Promise.resolve();
    const freshChart = document.head.querySelector<HTMLLinkElement>('link[data-tag="chart-css"]');
    expect(freshChart).not.toBeNull();
    expect(freshChart).not.toBe(retryOnce);
    freshChart!.dispatchEvent(new Event('load'));
    await expect(originRetry).resolves.toBe('guide-healed');
    await expect(importWithStyles(async () => 'wg-styled', 'test-wg-main', ['test-guide-ex'])).resolves.toBe('wg-styled');

    // Mutually dependent sharedScopes invoked concurrently never deadlock.
    const [a, b] = await Promise.all([
      importWithStyles(async () => 'a', 'test-wg-main', ['test-guide-ex']),
      importWithStyles(async () => 'b', 'test-guide-ex', ['test-wg-main'])
    ]);
    expect([a, b]).toEqual(['a', 'b']);

    // Online event heals remaining dead stylesheets in the background.
    let deadOther!: HTMLLinkElement;
    await expect(importWithStyles(async () => {
      deadOther = appendLink('later-heal');
      deadOther.dispatchEvent(new Event('error'));
      throw new Error('offline');
    }, 'test-online-heal')).rejects.toThrow();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    const healed = document.head.querySelector<HTMLLinkElement>('link[data-tag="later-heal"]');
    expect(healed).not.toBeNull();
    expect(healed).not.toBe(deadOther);
    healed!.dispatchEvent(new Event('load'));
    await Promise.resolve();
    await expect(importWithStyles(async () => 'ok', 'test-online-heal')).resolves.toBe('ok');
    expect(document.head.querySelector('link[data-tag="later-heal"]')).toBe(healed);

    // Disconnected links are safely skipped on retry.
    await expect(importWithStyles(async () => {
      const gone = appendLink('gone');
      gone.dispatchEvent(new Event('error'));
      throw new Error('offline');
    }, 'test-disconnected')).rejects.toThrow();
    document.head.querySelector('link[data-tag="gone"]')?.remove();
    await expect(importWithStyles(async () => 'recovered', 'test-disconnected')).resolves.toBe('recovered');
  });

  it('passes through cleanly when document, window, or HTMLLinkElement are partial non-DOM stubs', async () => {
    // Minimal document & window without addEventListener or document.head.
    vi.resetModules();
    vi.stubGlobal('document', { querySelectorAll: () => [] });
    vi.stubGlobal('window', { location: { search: '' } });
    try {
      const { importWithStyles: freshImport } = await import('./import-with-styles');
      await expect(freshImport(async () => 'ok', 'stub-minimal')).resolves.toBe('ok');
    } finally {
      vi.unstubAllGlobals();
    }

    // EventTarget document with head.querySelectorAll paired with window lacking addEventListener.
    vi.resetModules();
    const docNoWin = Object.assign(new EventTarget(), { head: { querySelectorAll: () => [] } });
    const winDocAdd = vi.spyOn(docNoWin, 'addEventListener');
    vi.stubGlobal('document', docNoWin);
    vi.stubGlobal('window', { location: { search: '' } });
    try {
      const { importWithStyles: freshImport } = await import('./import-with-styles');
      await expect(freshImport(async () => 'ok', 'stub-no-window-listener')).resolves.toBe('ok');
      expect(winDocAdd).toHaveBeenCalledWith('error', expect.any(Function), true);
      expect(winDocAdd).toHaveBeenCalledWith('load', expect.any(Function), true);
    } finally {
      vi.unstubAllGlobals();
    }

    // EventTarget document with head.querySelectorAll when HTMLLinkElement is unavailable (Node tests).
    vi.resetModules();
    const docNoLink = Object.assign(new EventTarget(), { head: { querySelectorAll: () => [] } });
    const linkDocAdd = vi.spyOn(docNoLink, 'addEventListener');
    vi.stubGlobal('document', docNoLink);
    vi.stubGlobal('HTMLLinkElement', undefined);
    try {
      const { importWithStyles: freshImport } = await import('./import-with-styles');
      await expect(freshImport(async () => 'ok', 'stub-no-link-ctor')).resolves.toBe('ok');
      expect(linkDocAdd).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
