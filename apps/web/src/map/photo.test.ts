import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reset } from '../core/state.ts';

const SOURCES = [
  { attribution: '<a href="https://x">&copy; World</a>' },
  { attribution: 'Tirol &amp; Co', bounds: [[10, 46, 13, 48]] as const },
  { attribution: 'Close up', minZoom: 14 },
  { attribution: 'Snow', seasons: ['q1'] }
];
/** Loads the module for a site with a tile server that gives these answers in turn; null is a failure. */
async function siteWith(...answers: readonly (object | null)[]) {
  vi.stubEnv('VITE_SATELLITE_TILES', 'https://tiles.test/v1/satellite/{mode}/{z}/{x}/{y}');
  const fetched = vi.fn<(url: string) => Promise<Response>>();
  for (const answer of answers) fetched.mockResolvedValueOnce(answer ? Response.json(answer) : new Response(null));
  fetched.mockResolvedValue(new Response(null, { status: 503 }));
  vi.stubGlobal('fetch', fetched);
  const photo = await import('./photo.ts');
  /* the module has its own copy of the state */
  const state = (await import('../core/state.ts')).S;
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

describe('satellite pictures', () => {
  const answered = () => vi.advanceTimersByTimeAsync(0);
  it('wait for the tile server, which announces their size, depth and providers', async () => {
    const { photoNow, photoCredits, fetched } = await siteWith({ tileSize: 512, maxZoom: 17, sources: SOURCES });
    expect([photoNow(), photoCredits()]).toEqual([null, []]);
    await answered();
    const tiles = 'https://tiles.test/v1/satellite/base/{z}/{x}/{y}';
    expect(photoNow()).toEqual({ tiles, size: 512, deepest: 17 });
    expect(photoNow()).toBe(photoNow());
    expect(photoCredits()).toContain('© World');
    await vi.advanceTimersByTimeAsync(3_600_000);
    photoNow();
    expect(fetched.mock.calls).toEqual([['https://tiles.test/v1/satellite/meta']]);
  });
  it('have the usual size and a general credit after a failure, and it is asked again a minute later', async () => {
    const { photoNow, photoCredits } = await siteWith(null, { tileSize: 512, attribution: 'Sky Ltd' });
    photoNow();
    await answered();
    expect([photoNow()?.size, photoCredits()]).toEqual([256, ['Satellite imagery']]);
    await vi.advanceTimersByTimeAsync(61_000);
    photoNow();
    await answered();
    expect([photoNow()?.size, photoCredits()]).toEqual([512, ['Sky Ltd']]);
  });
  it('are not requested for the other looks of the map', async () => {
    const { photoNow, photoCredits, state, fetched } = await siteWith({ tileSize: 512 });
    state.theme = 'stone';
    expect([photoNow(), photoCredits(), fetched.mock.calls]).toEqual([null, [], []]);
  });
});
describe('credits', () => {
  it('are those of the providers in view', async () => {
    const { creditsIn } = await siteWith();
    expect(creditsIn(SOURCES, [11, 47, 11.5, 47.5], 11)).toEqual(['© World', 'Tirol & Co']);
    expect(creditsIn(SOURCES, [170, -45, 171, -44], 15)).toEqual(['© World', 'Close up']);
  });
  it('are plain text', async () => {
    const { wordsOf } = await siteWith();
    expect(wordsOf('<img src=x onerror=alert(1)>  Name <b>of</b>\n it')).toBe('Name of it');
  });
});
