/** Rough arrival marking when wind is missing on part of a route. */
import { describe, expect, it } from 'vitest';
import { country, options, over, routeEast } from '../../test/routes.ts';
import { kmh } from '../limits.ts';
import { flyRoute, isRoughAt, type RouteOptions } from './index.ts';

const FINE = over();

describe('rough arrivals on missing wind', () => {
  const { points } = routeEast([30, 30]);
  const withGap = (gapM: number, change: Partial<RouteOptions> = {}) =>
    flyRoute(
      points,
      13,
      { ...options, ...change },
      country((_at, _t, metres) => (metres >= 30_000 && metres < 30_000 + gapM ? null : FINE))
    );
  it('leaves a 2.9 km gap plain and marks a 3.1 km gap on a 60 km route, keeping the earlier leg plain', () => {
    const plain = withGap(2900);
    const rough = withGap(3100);
    expect([plain.rough, isRoughAt(plain, plain.metres)]).toEqual([[false, false, false], false]);
    expect([
      rough.rough,
      isRoughAt(rough, 0),
      isRoughAt(rough, 29_000),
      isRoughAt(rough, 32_900),
      isRoughAt(rough, 33_100),
      isRoughAt(rough, rough.metres)
    ]).toEqual([[false, false, true], false, false, false, true, true]);
    const gapStretch = rough.stretches.find(s => !s.wind)!;
    expect([gapStretch.verdict, gapStretch.reason, gapStretch.soft]).toEqual(['unknown', 'missing', true]);
  });
  it('marks an XC schedule by the same rule, while manual ground speed stays plain', () => {
    const sched = { overGround: true, legSpeeds: [kmh(24), kmh(24)] };
    expect(withGap(2900, sched).rough).toEqual([false, false, false]);
    expect(withGap(3100, sched).rough).toEqual([false, false, true]);
    expect(withGap(3100, { overGround: true }).rough).toEqual([false, false, false]);
  });
});
