import { expect, it } from 'vitest';
import { clockAt, waitingFeed } from '@av/feed';
import { clockNow, msOf, syncClock } from './clock.ts';
import { connect, invalidate } from './feed.ts';
import { S } from './state.ts';

it('preserves local noon when a nearby launch is in a different zone', () => {
  const now = Date.UTC(2026, 6, 13, 12);
  connect({ ...waitingFeed(), clock: ({ lat }) => clockAt(lat < 41.9 ? 'Europe/Lisbon' : 'Europe/Madrid', now) });
  S.t = 12;
  for (const lat of [41.94, 41.8798, 41.94]) {
    S.requested = { lat, lon: -7.721 };
    syncClock();
    const zone = lat < 41.9 ? 'Europe/Lisbon' : 'Europe/Madrid';
    expect(clockNow().zone).toBe(zone);
    invalidate();
    syncClock();
    expect([S.t, msOf(S.t)]).toEqual([12, clockAt(zone, now).ms(12)]);
  }
});
