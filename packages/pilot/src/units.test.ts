import { describe, expect, it } from 'vitest';
import { formatter, IMPERIAL, METRIC } from './units.ts';

const metric = formatter(METRIC);
const imperial = formatter(IMPERIAL);
describe('numbers as the pilot reads them', () => {
  it('rounds heights to what a forecast can know', () => {
    expect([metric.height(1783), metric.height(12), imperial.height(1783)]).toEqual(['1,780', '10', '5,850']);
    expect([metric.altitude(2134), metric.rise(212), metric.exact(1783.4)]).toEqual(['2,130 m', '210 m', '1,783 m']);
  });
  it('has a sign for a ceiling that is none', () => {
    expect([metric.height(Infinity), imperial.altitude(Infinity)]).toEqual(['∞', '∞ ft']);
  });
  it('knows every unit of wind and climb', () => {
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
  it('calls next to no wind calm', () => {
    expect([metric.windFrom(0.3, 90), metric.windFrom(5, 88)]).toEqual(['Calm', 'E 18 km/h']);
  });
  it('writes the time of day over midnight', () => {
    expect([metric.clock(14.5), metric.clock(38), metric.clock(-1.25), metric.clock(23.999)]).toEqual([
      '14:30',
      '14:00',
      '22:45',
      '00:00'
    ]);
  });
  it('writes distances and durations short', () => {
    expect([metric.distance(420), metric.distance(4230), metric.distance(42_300), imperial.distance(4230)]).toEqual([
      '420 m',
      '4.2 km',
      '42 km',
      '2.6 mi'
    ]);
    expect([metric.duration(42), metric.duration(125)]).toEqual(['42 min', '2 h 05']);
  });
  it('puts ticks at round heights', () => {
    expect(metric.ticks(900, 3100)).toEqual([1000, 2000, 3000]);
    expect(imperial.ticks(900, 3100)).toHaveLength(3);
  });
});
