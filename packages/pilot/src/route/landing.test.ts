import { describe, expect, it } from 'vitest';
import { inWords, noon } from '../../test/noon.ts';
import { country, GROUND, options, over, routeEast, type Weather } from '../../test/routes.ts';
import type { AirAt } from '../facts.ts';
import { kmh } from '../limits.ts';
import { flyRoute, passingAt } from './index.ts';

const FINE = over();
describe('weather at the landing', () => {
  const { points } = routeEast([12.1]);
  const trip = (weather: Weather) => flyRoute(points, 13, options, country(weather));
  it('uses the hour of arrival even if the last stretch begins in the previous one', () => {
    const fog = over(noon({ ground: GROUND, speed: 0, sight: 100 }));
    const flight = trip((_at, t) => (t >= 13.5 ? fog : FINE));
    expect(flight.stretches.at(-1)!.t).toBeLessThan(13.5);
    expect(flight.times.at(-1)).toBeGreaterThan(13.5);
    expect(inWords(flight)).toBe('no in-cloud');
    expect(flight.worst?.landing?.decides).toBe(true);
    const at = passingAt(flight, Math.round(flight.metres));
    expect(at.stretch.air).toBe(fog.air);
    expect(at.t).toBe(flight.times.at(-1));
  });
  it.each<readonly [string, AirAt | null]>([
    ['no wind-far', over(noon({ speed: 40, gust: kmh(40) }))],
    ['no gust-far', over(noon({ gust: kmh(50) }))],
    ['no storm', over(noon({ storm: 2 }))],
    ['no rain', over(noon({ rain: 2 }))],
    ['care dusk', over(noon(), { light: 'dusk' })],
    ['no dark', over(noon(), { light: 'dark' })],
    ['unknown missing', null]
  ])('checks the last point itself: %s', (words, there) => {
    const result = trip(([x]) => (x > points.at(-1)![0] - 1 ? there : FINE));
    expect(inWords(result)).toBe(words);
  });
});
