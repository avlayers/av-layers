import { expect, it, vi } from 'vitest';
import { fixtureBuild } from '../../../../tests/forecast-fixture';
import { liftFallbackUrl, reportLiftFallback } from './lift-fallback-report';

it('reports whether the fallback drew a coarse or a full raster', () => {
  const full = fixtureBuild(), coarse = fixtureBuild();
  coarse.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
  for (const artifact of coarse.manifest.artifacts) artifact.maxZoom = 7;
  const parse = (url: string) => Object.fromEntries(new URL(url).searchParams);
  expect(liftFallbackUrl('https://api.test/', full, 'usable-lift-msl', 'frame')).toMatch(/^https:\/\/api\.test\/v1\/events\/lift-fallback\?/);
  expect(parse(liftFallbackUrl('https://api.test', full, 'usable-lift-msl', 'frame'))).toEqual({ model: full.manifest.model, layer: 'usable-lift-msl', scope: 'frame', raster: 'full' });
  expect(parse(liftFallbackUrl('https://api.test', coarse, 'usable-lift-agl', 'build'))).toMatchObject({ scope: 'build', raster: 'coarse' });
});

it('sends one keepalive request and swallows failures', async () => {
  const build = fixtureBuild(), rejected = vi.fn(async () => { throw new Error('offline'); });
  expect(() => reportLiftFallback('https://api.test', build, 'usable-lift-msl', 'frame', rejected as unknown as typeof fetch)).not.toThrow();
  expect(rejected).toHaveBeenCalledWith(expect.stringContaining('/v1/events/lift-fallback?'), expect.objectContaining({ keepalive: true, credentials: 'omit' }));
  const throwing = vi.fn(() => { throw new Error('blocked'); });
  expect(() => reportLiftFallback('https://api.test', build, 'usable-lift-msl', 'frame', throwing as unknown as typeof fetch)).not.toThrow();
  await Promise.resolve();
});
