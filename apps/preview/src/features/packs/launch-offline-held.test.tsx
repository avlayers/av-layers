// @vitest-environment happy-dom
import { signal } from '@preact/signals';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SITE_TILES } from '@av/client/site-version';
import { deferred } from '~tests/client-fetch';
import type { PacksState } from '@av/packs/session';
import type { Pack } from '@av/packs/store';
import type { Site } from '../sites/site-catalog';

const mocks = vi.hoisted(() => ({ launchPacks: vi.fn(), point: vi.fn<() => Promise<boolean>>() }));
vi.mock('./browser-packs', () => ({ launchPacks: mocks.launchPacks }));
// The hold is whole and the launch's point is stored unless a test says otherwise.
vi.mock(import('@av/packs/store'), async original => ({
  ...await original(),
  packWhole: () => true,
  withPackStore: (read => read({} as never)) as typeof import('@av/packs/store').withPackStore,
  hasPoint: () => mocks.point()
}));

const SITE: Site = { name: 'Interlaken', lat: 46.686, lon: 7.863, country: 'CH', region: 'Bern', wind: 0 };
const ASSETS = '/assets/launches.js';
const HOUR = 3_600_000;
const pack = (keptMs: number): Pack => ({
  id: 'site:46.686,7.863', name: 'Interlaken', bounds: [7.5, 46.4, 8.2, 46.9], detail: [], createdAt: 1,
  launch: { slug: 'interlaken', version: SITE_TILES.version, site: SITE },
  builds: [{ model: 'gfs', buildId: 'b1', cycle: '2027010200', held: true, heldAt: 1, throughMs: Date.now() + keptMs - HOUR } as never]
});

let host: HTMLElement;
const state = signal<PacksState>({ packs: [], active: null, pass: null, busy: false, failed: null, usage: null, quota: null, persisted: null });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  host = document.createElement('div');
  document.body.append(host);
  document.head.innerHTML = `<meta name="launch-assets" content="${ASSETS}">`;
  vi.stubGlobal('navigator', { onLine: true, userAgent: navigator.userAgent, maxTouchPoints: 0, serviceWorker: Object.assign(new EventTarget(), { controller: {} }) });
  vi.stubGlobal('caches', { open: async () => ({
    // Plain objects: a real Response body reads on the event loop, beyond the fake clock's reach.
    match: async () => ({ text: async () => `<html>${ASSETS}</html>` }),
    keys: async () => [{ url: `https://app.test${ASSETS}` }]
  }) });
  mocks.launchPacks.mockReturnValue({ state, launch: vi.fn(async () => {}), cancel: vi.fn(), dispose: vi.fn() });
  mocks.point.mockResolvedValue(true);
});
afterEach(() => { render(null, host); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

async function mount(kept: Pack) {
  state.value = { ...state.value, packs: [kept] };
  const { LaunchDownload } = await import('./launch-offline');
  await act(async () => render(<LaunchDownload site={SITE} slug="interlaken" api="https://api.test" starred={false} buildId="b1" />, host));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  return () => host.querySelector('button')!.textContent;
}

it('keeps Offline ✓ through a focus re-check of a valid hold', async () => {
  const label = await mount(pack(HOUR));
  expect(label()).toBe('Offline ✓');
  const slow = deferred<boolean>();
  mocks.point.mockReturnValueOnce(slow.promise);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(label()).toBe('Offline ✓');
  await act(async () => { slow.resolve(true); await slow.promise; });
  expect(label()).toBe('Offline ✓');
});

it('drops Offline ✓ when the check rejects, the hold expires or the area is removed', async () => {
  const label = await mount(pack(HOUR));
  mocks.point.mockRejectedValueOnce(new Error('idb'));
  await act(async () => { window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(0); });
  expect(label()).toBe('Download');

  await act(async () => { window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(0); });
  expect(label()).toBe('Offline ✓');
  await act(async () => { await vi.advanceTimersByTimeAsync(HOUR + 1); });
  expect(label()).toBe('Download');

  await act(async () => { state.value = { ...state.value, packs: [pack(HOUR)] }; });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(label()).toBe('Offline ✓');
  await act(async () => { state.value = { ...state.value, packs: [] }; });
  expect(label()).toBe('Download');
});

it('ignores a slow check that lands after a later one dropped the hold', async () => {
  const label = await mount(pack(HOUR));
  const slow = deferred<boolean>();
  mocks.point.mockReturnValueOnce(slow.promise).mockRejectedValueOnce(new Error('idb'));
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await act(async () => { window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(0); });
  expect(label()).toBe('Download');
  await act(async () => { slow.resolve(true); await slow.promise; await vi.advanceTimersByTimeAsync(0); });
  expect(label()).toBe('Download');
});
