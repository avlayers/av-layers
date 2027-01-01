import { expect, it } from 'vitest';
import { clockAt, ready } from '@av/feed';
import { kmh, latLon, step, xy } from '@av/pilot';
import { endScrub, msOf, S, scrubTo, startScrub } from '@av/state';
import { momentIn } from '../../../packages/feed/src/live/frames.ts';
import { buildOf, CYCLE, firstHours, NOW } from '../../../packages/feed/test/served.ts';
import { field, noon } from '../../../packages/pilot/test/noon.ts';
import { briefCall } from '../src/route/brief.ts';
import { routeNow } from '../src/route/flight.ts';
import { changed, open, setLine, settle, use } from './app.ts';
import { calmWeek } from './weather.ts';

const build = buildOf({ model: 'gfs', id: 'b', cycle: CYCLE, hours: firstHours(72) });
// A storm until 08:00 UTC, with strong easterly wind in the 08:00 frame.
function at(ms: number) {
  const pair = momentIn(build, ms);
  return (
    pair &&
    noon({
      at: ms,
      validAt: pair.now.at,
      from: 90,
      speed: pair.now.at === NOW ? 75 : 3,
      storm: pair.next.at === NOW ? 3 : 0
    })
  );
}

it.each(['UTC', 'Asia/Kolkata', 'Asia/Kathmandu'])(
  'samples departure and arrival at the same instants in %s',
  async zone => {
    const clock = clockAt(zone, NOW);
    const start = xy(32.06, 76.74);
    const end = step(start, 90, 5000);
    use(
      changed(
        {
          clock: () => clock,
          week: () => ready({ at, run: () => null }),
          along: () => ready({ at: (_, ms) => at(ms) }),
          hoursAt: (places, ms) => ready(places.map(() => at(ms))),
          relief: () => ready({ at: () => 1200 }),
          launches: () => ready([field({ ...latLon(start), at: start, alt: 1200 })]),
          airspace: () => ready([])
        },
        calmWeek()
      )
    );
    await open('route', setLine(start, end), 'route-ground');
    for (const minutes of [0, 15, 30]) {
      startScrub();
      scrubTo(0, clock.now + minutes / 60);
      endScrub();
      await settle();
      const when = NOW + minutes * 60_000;
      expect(msOf(S.t)).toBe(when);
      const flight = routeNow()!;
      const arrival = flight.stretches.at(-1)!.landing!.air!.hour;
      expect(flight.launchAir?.hour.storm).toBe(minutes === 0 ? 3 : 0);
      expect(arrival.at).toBe(when + 15 * 60_000);
      expect(arrival.storm).toBe(0);
      expect(arrival.validAt).toBe(minutes === 0 ? NOW : NOW + 3_600_000);
      expect(arrival.u).toBeCloseTo(-kmh(minutes === 0 ? 75 : 3));
      expect(flight.verdict).toBe(minutes < 30 ? 'no' : 'ok');
      expect(briefCall(S.route.points).verdict).toBe(flight.verdict);
    }
  }
);
