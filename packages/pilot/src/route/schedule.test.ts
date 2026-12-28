/** XC per-leg speed, launch dwell, and full speed-bar polar tests for `flyRoute`. */
import { describe, expect, it } from 'vitest';
import { noon } from '../../test/noon.ts';
import { country, options, over, routeEast } from '../../test/routes.ts';
import { kmh } from '../limits.ts';
import { flyRoute, passingAt } from './index.ts';

const barWing = (speedKmh: number, sinkMps: number) => {
  const speed = kmh(speedKmh);
  return { speed, ratio: speed / sinkMps, sink: 0 };
};

describe('XC scheduled route evaluation', () => {
  it('applies per-leg ground speeds, launch climb-out dwell, and realistic speed-bar polar sink without poisoning way', () => {
    const { points } = routeEast([10, 20]);
    const calm = over(noon({ speed: 5, from: 270 }));
    const stronger = over(noon({ speed: 20, from: 270 }));
    const hgBar = barWing(82, 2.85);
    const trip = flyRoute(
      points,
      11,
      {
        ...options,
        overGround: true,
        speed: kmh(25),
        legSpeeds: [kmh(20), kmh(40)],
        launchDwellS: 900,
        polarWing: hgBar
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
        polarWing: hgBar
      },
      country(headwind)
    );
    expect(hg.stretches.every(s => s.reason !== 'slow-ground')).toBe(true);
    expect(hg.way.every(([, z]) => Number.isFinite(z))).toBe(true);
    /* Realistic full-bar sink: 2.85 m/s over (82 - 38) km/h = ~233 m/km, strictly worse than inflated trim L/D */
    const perKm = hg.stretches[0]!.sinks / (hg.stretches[0]!.length / 1000);
    expect(perKm).toBeGreaterThan(200);
  });

  it('flags blown-backwards headwind as slow-ground when headwind exceeds polarWing or wing speed on shared links', () => {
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
        polarWing: barWing(22, 2.0)
      },
      country(strong)
    );
    expect(pgBlown.verdict).toBe('no');
    expect(pgBlown.reason).toBe('slow-ground');
    expect(pgBlown.way.every(([, z]) => Number.isFinite(z))).toBe(true);

    /* Shared link without polarWing must use pilot wing.speed, not invent a higher airspeed */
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
