import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitingFeed } from '@av/feed';
import { reset } from '@av/state/testing';

const TILES = 'https://tiles.test/v1/satellite/{mode}/{z}/{x}/{y}';

/** Loads the module for a site with a tile server that gives these answers in turn; null is a failure. */
async function siteWith(...answers: readonly (object | null)[]) {
  vi.stubEnv('VITE_SATELLITE_TILES', TILES);
  const fetched = vi.fn<(url: string) => Promise<Response>>();
  for (const answer of answers) fetched.mockResolvedValueOnce(answer ? Response.json(answer) : new Response(null));
  fetched.mockResolvedValue(new Response(null, { status: 503 }));
  vi.stubGlobal('fetch', fetched);
  const photo = await import('./photo.ts');
  /* the module has its own copy of the state */
  const state = (await import('@av/state/testing')).S;
  Object.assign(state, { theme: 'sat' });
  return { ...photo, state, fetched };
}
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', () => 0);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  reset();
});

it('satellite pictures are a map style only with a tile server, or on the sample map', async () => {
  const styles = async (tiles: string, isInvented: boolean) => {
    vi.resetModules();
    vi.stubEnv('VITE_SATELLITE_TILES', tiles);
    const { connect } = await import('@av/state');
    connect({ ...waitingFeed(), ...(isInvented && { invented: true }) });
    return (await import('./photo.ts')).mapStyles().includes('sat');
  };
  expect([await styles('', false), await styles('', true), await styles(TILES, false)]).toEqual([false, true, true]);
});
describe('satellite pictures', () => {
  const answered = () => vi.advanceTimersByTimeAsync(0);
  it('wait for the tile server, which announces their size, depth and providers', async () => {
    const { photoNow, photoCredits, fetched } = await siteWith({
      tileSize: 512,
      maxZoom: 17,
      sources: [{ attribution: '&copy; World' }]
    });
    expect([photoNow(), photoCredits()]).toEqual([null, []]);
    await answered();
    const tiles = 'https://tiles.test/v1/satellite/base/{z}/{x}/{y}';
    expect(photoNow()).toEqual({ tiles, size: 512, deepest: 17 });
    expect(photoNow()).toBe(photoNow());
    expect(photoCredits()).toEqual([{ name: '© World' }]);
    await vi.advanceTimersByTimeAsync(3_600_000);
    photoNow();
    expect(fetched.mock.calls).toEqual([['https://tiles.test/v1/satellite/meta']]);
  });
  it('have the usual size and a general credit after a failure, and it is asked again a minute later', async () => {
    const { photoNow, photoCredits } = await siteWith(null, { tileSize: 512, attribution: 'Sky Ltd' });
    photoNow();
    await answered();
    expect([photoNow()?.size, photoCredits()]).toEqual([256, [{ name: 'Satellite imagery' }]]);
    await vi.advanceTimersByTimeAsync(61_000);
    photoNow();
    await answered();
    expect([photoNow()?.size, photoCredits()]).toEqual([512, [{ name: 'Sky Ltd' }]]);
  });
  it('are not requested for the other looks of the map', async () => {
    const { photoNow, photoCredits, state, fetched } = await siteWith({ tileSize: 512 });
    state.theme = 'stone';
    expect([photoNow(), photoCredits(), fetched.mock.calls]).toEqual([null, [], []]);
  });
});
