import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

async function renderer(search: string) {
  vi.stubGlobal('navigator', { webdriver: true });
  vi.stubGlobal('location', { search });
  return (await import('./wind-particle-layer')).isSoftwareOrAutomatedRenderer();
}

it('reduces quality under automation unless the page loaded with the full render profile', async () => {
  expect(await renderer('?model=gfs')).toBe(true);
  vi.resetModules();
  expect(await renderer('?model=gfs&renderQuality=full')).toBe(false);
  vi.resetModules();
  expect(await renderer('?renderQuality=reduced')).toBe(true);
});
