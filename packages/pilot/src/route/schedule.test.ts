/** XC per-leg speed, launch dwell, and polar speed-cap tests for `flyRoute`. */
import { describe, expect, it } from 'vitest';
import { noon } from '../../test/noon.ts';
import { country, options, over, routeEast } from '../../test/routes.ts';
import { kmh } from '../limits.ts';
import { flyRoute, passingAt } from './index.ts';

describe('XC scheduled route evaluation', () => {
  it('applies per-leg ground speeds, launch climb-out dwell, and polar speed cap without poisoning way', () => {
    const { points } = routeEast([10, 20]);
    const calm = over(noon({ speed: 5, from: 270 }));
    const stronger = over(noon({ speed: 20, from: 270 }));
    const trip = flyRoute(
      points,
      11,
      {
        ...options,
        overGround: true,
        speed: kmh(25),
        legSpeeds: [kmh(20), kmh(40)],
        launchDwellS: 900,
        polarSpeed: kmh(82)
      },
      country((_at, t) => (t < 11.1 ? calm : stronger))
    );
    expect(trip.times[0]).toBe(11);
    expect(trip.times[1]).toBeCloseTo(11.75, 1);
    expect(trip.times[2]).toBeCloseTo(12.25, 1);
    const atStart = passingAt(trip, 0);
    expect(atStart.t).toBe(11);
    expect(atStart.stretch.air).toBe(calm.air);

    const headwind = over(noon({ speed: 38, from: 90 }));
    const hg = flyRoute(
      points,
      11,
      {
        ...options,
        wing: { ...options.wing, speed: kmh(36) },
        overGround: true,
        speed: kmh(20),
        legSpeeds: [kmh(16), kmh(32)],
        polarSpeed: kmh(82)
      },
      country(headwind)
    );
    expect(hg.stretches.every(s => s.reason !== 'slow-ground')).toBe(true);
    expect(hg.way.every(([, z]) => Number.isFinite(z))).toBe(true);
  });

  it('flags blown-backwards headwind as slow-ground when headwind exceeds polarSpeed or wing speed on shared links', () => {
    const { points } = routeEast([10, 20]);
    const strong = over(noon({ speed: 25, from: 90 }));
    const pgBlown = flyRoute(
      points,
      11,
      {
        ...options,
        wing: { ...options.wing, speed: kmh(20) },
        overGround: true,
        speed: kmh(18),
        legSpeeds: [kmh(16), kmh(24)],
        polarSpeed: kmh(22)
      },
      country(strong)
    );
    expect(pgBlown.verdict).toBe('no');
    expect(pgBlown.reason).toBe('slow-ground');
    expect(pgBlown.way.every(([, z]) => Number.isFinite(z))).toBe(true);

    /* Shared link without polarSpeed must use pilot wing.speed, not invent a higher airspeed */
    const sharedBlown = flyRoute(
      points,
      11,
      {
        ...options,
        wing: { ...options.wing, speed: kmh(20) },
        overGround: true,
        speed: kmh(20),
        legSpeeds: [kmh(28), kmh(28)]
      },
      country(strong)
    );
    expect(sharedBlown.verdict).toBe('no');
    expect(sharedBlown.reason).toBe('slow-ground');
    expect(sharedBlown.way.every(([, z]) => Number.isFinite(z))).toBe(true);
  });
});
