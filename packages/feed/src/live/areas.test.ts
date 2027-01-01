import { expect, it, vi } from 'vitest';
import { misstatesAreas } from '../../test/same.ts';
import type { OfflineHost } from './areas/index.ts';
import { createLiveFeed } from './index.ts';

const fetch = async (): Promise<Response> => new Response('[]');
/** A chunk that never loads, counting each try. */
const counted = () => vi.fn(() => new Promise<never>(() => {}));

it('saves areas exactly when the app gives it a host, without loading anything', () => {
  const loadAreas = counted();
  const without = createLiveFeed({ api: 'https://example.test', fetch });
  const withHost = createLiveFeed({
    api: 'https://example.test',
    fetch,
    offline: () => new Promise<OfflineHost>(() => {}),
    loadAreas
  });
  try {
    expect([without.savesAreas, withHost.savesAreas]).toEqual([false, true]);
    expect(loadAreas).not.toHaveBeenCalled();
    expect(misstatesAreas(without)).toBe(false);
    expect(misstatesAreas(withHost)).toBe(false);
  } finally {
    without.dispose();
    withHost.dispose();
  }
});

it('starts the engine after the first forecast only on a device that keeps areas, and when the link comes back', async () => {
  const loadAreas = counted();
  let tracks = false;
  let shown = (): void => {};
  const landAfter = new Promise<void>(done => {
    shown = done;
  });
  const live = createLiveFeed({
    api: 'https://example.test',
    fetch,
    landAfter,
    offline: () => new Promise<OfflineHost>(() => {}),
    loadAreas,
    tracksAreas: () => tracks
  });
  try {
    shown();
    await Promise.resolve();
    await Promise.resolve();
    expect(loadAreas).not.toHaveBeenCalled();
    tracks = true;
    live.retry();
    expect(loadAreas).toHaveBeenCalledTimes(1);
  } finally {
    live.dispose();
  }
});
