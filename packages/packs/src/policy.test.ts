import { afterEach, expect, it, vi } from 'vitest';
import { autoDownload, readPolicy, watchPolicy } from './policy';

afterEach(() => { vi.unstubAllGlobals(); });

it('reads the stored policy, Wi-Fi when unset or unknown', () => {
  const read = (value: string | null) => readPolicy(key => (key === 'av.packs.network' ? value : null));
  expect([read('manual'), read('any'), read('wifi'), read(null), read('cellular')]).toEqual(['manual', 'any', 'wifi', 'wifi', 'wifi']);
});

it('only trusts a reported Wi-Fi link by default, and honours manual, offline and constrained links', () => {
  const link = { offline: false, constrained: false, wifi: false };
  expect(autoDownload('wifi', link)).toBe(false);
  expect(autoDownload('any', link)).toBe(true);
  expect(autoDownload('wifi', { ...link, wifi: true })).toBe(true);
  expect(autoDownload('manual', { ...link, wifi: true })).toBe(false);
  expect(autoDownload('any', { ...link, wifi: true, constrained: true })).toBe(false);
  expect(autoDownload('any', { ...link, wifi: true, offline: true })).toBe(false);
});

it('checks again on- and offline and on another tab\'s policy, until stopped', () => {
  const win = new EventTarget(), check = vi.fn();
  vi.stubGlobal('window', win);
  const stop = watchPolicy(check);
  win.dispatchEvent(new Event('online'));
  win.dispatchEvent(new Event('offline'));
  win.dispatchEvent(Object.assign(new Event('storage'), { key: 'av.packs.network' }));
  win.dispatchEvent(Object.assign(new Event('storage'), { key: 'av.units' }));
  expect(check).toHaveBeenCalledTimes(3);
  stop();
  win.dispatchEvent(new Event('online'));
  expect(check).toHaveBeenCalledTimes(3);
});
