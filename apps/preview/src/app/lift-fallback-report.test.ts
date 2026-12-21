import { expect, it, vi } from 'vitest';
import { fixtureBuild } from '~tests/forecast-fixture';
import { reportLiftFallback } from './lift-fallback-report';

it('sends one keepalive request and swallows failures', async () => {
  const build = fixtureBuild(), rejected = vi.fn(async () => { throw new Error('offline'); });
  expect(() => reportLiftFallback('https://api.test', build, 'usable-lift-msl', 'device', rejected as unknown as typeof fetch)).not.toThrow();
  expect(rejected).toHaveBeenCalledWith(expect.stringContaining('/v1/events/lift-fallback?'), expect.objectContaining({ keepalive: true, credentials: 'omit' }));
  const throwing = vi.fn(() => { throw new Error('blocked'); });
  expect(() => reportLiftFallback('https://api.test', build, 'usable-lift-msl', 'device', throwing as unknown as typeof fetch)).not.toThrow();
  await Promise.resolve();
});
