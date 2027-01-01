// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hasMissingParts } from '@av/feed';
import { S, toast } from '@av/state/testing';
import { pageView, paneView, prepareViews, reliefView } from './parts/panes.ts';
import { pages, panes, relief } from './register.ts';
import { part, usePart } from './parts/lazy.ts';

vi.hoisted(() => vi.resetModules());
const host = document.createElement('div');
beforeEach(() => {
  vi.useFakeTimers();
  S.message = null;
});
afterEach(() => {
  render(null, host);
  vi.restoreAllMocks();
  vi.useRealTimers();
});
it('reads all descriptors without starting imports, including during layout and Back', () => {
  S.relief = 'open';
  const loads = [panes.route, pages.share, relief].map(feature => vi.spyOn(feature, 'load'));
  expect([paneView('route'), pageView('share'), reliefView()]).toEqual([null, null, null]);
  for (const load of loads) expect(load).not.toHaveBeenCalled();
  S.relief = null;
});
it('warms once, shares in-flight work and retries failed imports on the next opening', async () => {
  const load = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue('view');
  const feature = part(load);
  const first = feature.load();
  expect(feature.load()).toBe(first);
  await expect(first).rejects.toThrow('offline');
  expect(feature.value).toBeNull();
  await feature.load();
  expect(feature.value).toBe('view');
  expect(load).toHaveBeenCalledTimes(2);
});
it('keeps a shared link open and loads its covered pane on return', async () => {
  const load = vi.spyOn(panes.launch, 'load').mockRejectedValue(new Error('offline'));
  vi.spyOn(pages.shared, 'load').mockResolvedValue(() => null);
  S.pane = 'launch';
  S.full = 'shared';
  try {
    prepareViews();
    await vi.advanceTimersByTimeAsync(0);
    expect(load).not.toHaveBeenCalled();
    expect(S.full).toBe('shared');
    load.mockResolvedValue({ Body: () => null });
    S.full = null;
    prepareViews();
    expect(load).toHaveBeenCalledOnce();
  } finally {
    S.full = null;
    S.pane = null;
    await vi.advanceTimersByTimeAsync(0);
  }
});
it('drops a late load failure after navigating away without replacing Undo', async () => {
  const load = vi.spyOn(pages.search, 'load').mockRejectedValue(new Error('offline'));
  S.full = 'search';
  prepareViews();
  prepareViews();
  S.full = 'settings';
  toast('copy', 'Route removed', 'route-undo');
  await vi.advanceTimersByTimeAsync(0);
  expect(load).toHaveBeenCalledOnce();
  expect([S.full, S.message?.undo]).toEqual(['settings', 'route-undo']);
  S.full = null;
});
it('stops optional retries when the consumer unmounts and can recover on return', async () => {
  const load = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue('XC');
  const feature = part(load);
  const View = () => <span>{usePart(feature)}</span>;
  render(<View />, host);
  await vi.advanceTimersByTimeAsync(0);
  expect([S.message?.words, hasMissingParts()]).toEqual(['Not loaded', true]);
  render(null, host);
  toast('copy', 'Route removed', 'route-undo');
  await vi.advanceTimersByTimeAsync(3000);
  expect([load.mock.calls.length, hasMissingParts(), S.message?.undo]).toEqual([1, false, 'route-undo']);
  render(<View />, host);
  await vi.advanceTimersByTimeAsync(0);
  expect(feature.value).toBe('XC');
});
it('ignores an import that first fails after unmount', async () => {
  const load = vi.fn<() => Promise<string>>().mockRejectedValue(new Error('offline'));
  const feature = part(load);
  const View = () => <span>{usePart(feature)}</span>;
  render(<View />, host);
  render(null, host);
  await vi.advanceTimersByTimeAsync(3000);
  expect([load.mock.calls.length, hasMissingParts(), S.message]).toEqual([1, false, null]);
});
