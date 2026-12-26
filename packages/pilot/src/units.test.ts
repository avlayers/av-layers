import { describe, expect, it } from 'vitest';
import { formatter, IMPERIAL, METRIC, signed, UNITS } from './units.ts';

const metric = formatter(METRIC);
const imperial = formatter(IMPERIAL);
describe('numbers in the units of the pilot', () => {
  it('round heights to the precision of a forecast', () => {
    expect([metric.height(1783), metric.height(12), imperial.height(1783)]).toEqual(['1,780', '10', '5,850']);
    expect([metric.altitude(2134), metric.rise(212), metric.exact(1783.4)]).toEqual(['2,130 m', '210 m', '1,783 m']);
  });
  it('have a symbol for an unlimited ceiling', () => {
    expect([metric.height(Infinity), imperial.altitude(Infinity)]).toEqual(['∞', '∞ ft']);
  });
  it('have steps that are the smallest difference in the display', () => {
    const difference = (show: (ms: number) => string, step: number): number =>
      Number(show(11 * step)) - Number(show(10 * step));
    const winds = UNITS.wind.map(wind => formatter({ ...METRIC, wind }));
    expect(winds.map(({ wind, steps }) => difference(wind, steps.wind))).toEqual([1, 1, 1, expect.closeTo(0.1)]);
    const climbs = UNITS.climb.map(climb => formatter({ ...METRIC, climb }));
    expect(climbs.map(({ climb, steps }) => difference(climb, steps.climb))).toEqual([
      expect.closeTo(0.1),
      10,
      expect.closeTo(0.1)
    ]);
  });
  it('support every unit of wind and climb rate', () => {
    expect([
      metric.wind(7),
      imperial.wind(7),
      formatter({ ...METRIC, wind: 'kt' }).wind(7),
      formatter({ ...METRIC, wind: 'm/s' }).wind(7)
    ]).toEqual(['25', '16', '14', '7.0']);
    expect([
      metric.climbRate(2.44),
      imperial.climbRate(2.44),
      formatter({ ...METRIC, climb: 'kt' }).climb(2.44)
    ]).toEqual(['2.4 m/s', '480 ft/min', '4.7']);
  });
  it('show very light wind as calm', () => {
    expect([metric.windFrom(0.3, 90), metric.windFrom(5, 88)]).toEqual(['Calm', 'E 18 km/h']);
  });
  it('write the time of day across midnight', () => {
    expect([metric.clock(14.5), metric.clock(38), metric.clock(-1.25), metric.clock(23.999)]).toEqual([
      '14:30',
      '14:00',
      '22:45',
      '00:00'
    ]);
  });
  it('write distances and durations in a short form', () => {
    expect([metric.distance(420), metric.distance(4230), metric.distance(42_300), imperial.distance(4230)]).toEqual([
      '420 m',
      '4.2 km',
      '42 km',
      '2.6 mi'
    ]);
    /* one decimal below 10 km and 10 miles */
    expect([940, 960, 9940, 9960].map(metric.distance)).toEqual(['940 m', '1.0 km', '9.9 km', '10 km']);
    expect([15_900, 20_000].map(imperial.distance)).toEqual(['9.9 mi', '12 mi']);
    expect([metric.duration(42), metric.duration(125)]).toEqual(['42 min', '2 h 05']);
  });
  it('write temperatures in both scales, and differences with their sign', () => {
    expect([metric.temp(-3.6), metric.degrees(21.4), imperial.temp(0), imperial.degrees(-40)]).toEqual([
      '-4°C',
      '21°',
      '32°F',
      '-40°'
    ]);
    expect([metric.warmer(1.25), metric.warmer(4.4), imperial.warmer(1)]).toEqual(['+1.3°', '+4°', '+1.8°']);
    expect([signed(120, metric.up), signed(-120, metric.up), signed(0, metric.up)]).toEqual(['+120', '−120', '0']);
    expect([signed(0.2, metric.wind), signed(-0.1, metric.wind)]).toEqual(['+1', '0']);
  });
  it('have round distances for the scale of a map', () => {
    const texts = (scale: typeof metric.scale) => [70, 900, 1999, 7000, 64_000].map(most => scale(most).text);
    expect(texts(metric.scale)).toEqual(['50 m', '500 m', '1 km', '5 km', '50 km']);
    expect(texts(imperial.scale)).toEqual(['200 ft', '2000 ft', '1 mi', '2 mi', '20 mi']);
    expect(imperial.scale(7000).metres).toBeCloseTo(3218.7, 1);
  });
  it('write slow air with finer steps', () => {
    const steps = [0, 0.013, 0.08, 0.33, 0.97, 1.46];
    expect(steps.map(metric.drift)).toEqual(['0', '0.01', '0.08', '0.3', '1', '1.5']);
    expect(steps.map(imperial.drift)).toEqual(['0', '3', '16', '60', '190', '290']);
  });
  it('round visibilities down, and long ones more', () => {
    expect([800, 1500, 4900, 7900, 10_000, 12_600, 38_000].map(metric.sight)).toEqual([
      '0.8',
      '1.5',
      '4.5',
      '7',
      '10',
      '10',
      '35'
    ]);
    expect([1500, 5000, 8000, 10_000].map(imperial.sight)).toEqual(['0.9', '3', '5', '6']);
  });
  it('have areas in square kilometres or square miles', () => {
    expect([metric.area(1234.4), imperial.area(1234.4)]).toEqual(['1,234 km²', '477 mi²']);
  });
  it('have round steps for dials', () => {
    const knots = formatter({ ...METRIC, wind: 'kt', climb: 'kt' });
    expect([metric.wind(5 * metric.turns.wind), knots.wind(5 * knots.turns.wind)]).toEqual(['5', '5']);
    expect([metric, imperial, knots].map(({ climb, turns }) => climb(3 * turns.climb))).toEqual(['0.3', '60', '0.6']);
    expect([metric.up(3 * metric.turns.height), imperial.up(3 * imperial.turns.height)]).toEqual(['150', '300']);
    expect(formatter({ ...METRIC, wind: 'm/s' }).turns.wind).toBe(0.5);
  });
  it('have ticks at round heights', () => {
    expect(metric.ticks(900, 3100)).toEqual([1000, 2000, 3000]);
    expect(imperial.ticks(900, 3100)).toHaveLength(3);
    expect(metric.lowTicks.map(metric.up)).toEqual(['100', '300', '500', '1,000', '2,000']);
    expect(imperial.lowTicks.map(imperial.up)).toEqual(['300', '1,000', '1,500', '3,000', '6,000']);
  });
});
