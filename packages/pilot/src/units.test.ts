import { describe, expect, it } from 'vitest';
import { displayedGustSpeed } from '@av/contracts/units';
import { SURFACE_VISIBILITY_BANDS_M } from '@av/soaring';
import { SIGHT } from './call/index.ts';
import { fillQuantities } from './quantities.ts';
import { formatter, IMPERIAL, METRIC, PER_MS, signed, UNITS, whole } from './units.ts';

const metric = formatter(METRIC);
const imperial = formatter(IMPERIAL);
describe('numbers in the units of the pilot', () => {
  it('round heights to the precision of a forecast', () => {
    expect([metric.height(1783), metric.height(12), imperial.height(1783)]).toEqual(['1780', '10', '5850']);
    expect([imperial.height(3048), whole(9999), whole(10_000), whole(-12_345)]).toEqual([
      '10,000',
      '9999',
      '10,000',
      '-12,345'
    ]);
    expect([metric.altitude(2134), metric.rise(212)]).toEqual(['2130 m', '210 m']);
  });
  it('have a symbol for an unlimited ceiling', () => {
    expect([metric.height(Infinity), imperial.altitude(Infinity)]).toEqual(['∞', '∞ ft']);
  });
  it('have a step that is the smallest difference in the display of a speed', () => {
    const difference = (show: (ms: number) => string, step: number): number =>
      Number(show(11 * step)) - Number(show(10 * step));
    const winds = UNITS.wind.map(wind => formatter({ ...METRIC, wind }));
    expect(winds.map(({ wind, step }) => difference(wind, step))).toEqual([1, 1, expect.closeTo(0.1)]);
  });
  it('support every unit of wind and climb rate, and no knots', () => {
    expect(Object.values(UNITS).flat()).not.toContain('kt');
    expect([metric.wind(7), imperial.wind(7), formatter({ ...METRIC, wind: 'm/s' }).wind(7)]).toEqual([
      '25',
      '16',
      '7.0'
    ]);
    expect([metric.climbRate(2.44), imperial.climbRate(2.44)]).toEqual(['2.4 m/s', '480 ft/min']);
  });
  it('has heights several days ahead on 250 m or 1000 ft, above a launch never rounded up', () => {
    const rough = [metric, imperial].map(({ roughHeightFrom }) => [
      roughHeightFrom(2580, null),
      roughHeightFrom(2580, 500),
      roughHeightFrom(650, 500)
    ]);
    expect(rough).toEqual([
      ['~2500', '~+2000', '<250'],
      ['~8000', '~+6000', '<1000']
    ]);
  });
  it('round gusts up like v1, and an exact one to itself', () => {
    const gusts = Array.from({ length: 301 }, (_, i) => i / 10);
    const v1 = (system: 'metric' | 'imperial') => gusts.map(gust => String(displayedGustSpeed(gust, system)));
    expect(gusts.map(metric.gust)).toEqual(v1('metric'));
    expect(gusts.map(imperial.gust)).toEqual(v1('imperial'));
    const slow = formatter({ ...METRIC, wind: 'm/s' });
    const fine = Array.from({ length: 3001 }, (_, i) => i / 100);
    expect(fine.filter(gust => Number(slow.gust(gust)) < gust)).toEqual([]);
    for (const { units, gust, wind, step } of [metric, imperial, slow]) {
      const exact = Array.from({ length: 100 }, (_, i) => (i * (units.wind === 'm/s' ? 0.1 : 1)) / PER_MS[units.wind]);
      expect(exact.map(gust), units.wind).toEqual(exact.map(wind));
      expect(Number(gust(36.01 * step)), units.wind).toBeGreaterThan(Number(wind(36.01 * step)));
    }
  });
  it('write the time of day across midnight', () => {
    expect([metric.clock(14.5), metric.clock(38), metric.clock(-1.25), metric.clock(23.999)]).toEqual([
      '14:30',
      '14:00',
      '22:45',
      '00:00'
    ]);
  });
  it('write distances with a decimal below 100', () => {
    expect([420, 42_300, 99_940, 99_960, 134_000].map(metric.distance)).toEqual([
      ...['0.4 km', '42.3 km', '99.9 km', '100 km', '134 km']
    ]);
    expect([4230, 161_000].map(imperial.distance)).toEqual(['2.6 mi', '100 mi']);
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
  it('round visibilities down without crossing warning bands in metric or imperial', () => {
    const cases: readonly (readonly [metres: number, km: string, mi: string])[] = [
      [0, '0', '0'],
      [300, '0.3', '0.1'],
      [800, '0.8', '0.4'],
      [1480, '1.4', '0.9'],
      [1486, '1.4', '0.9'],
      [1499, '1.4', '0.9'],
      [1500, '1.5', '0.9'],
      [4900, '4.5', '3'],
      [4951, '4.5', '3'],
      [4999, '4.5', '3'],
      [5000, '5', '3'],
      [7900, '7', '4.5'],
      [8000, '8', '4.5'],
      [10_000, '10', '6'],
      [12_600, '10', '7'],
      [38_000, '35', '20']
    ];
    expect(cases.map(([m]) => [m, metric.sight(m), imperial.sight(m)])).toEqual(cases);
    expect(
      [METRIC, IMPERIAL].map(units => fillQuantities(`{distance ${SIGHT.no}} / {distance ${SIGHT.care}}`, units))
    ).toEqual([
      `${SURFACE_VISIBILITY_BANDS_M.veryLow / 1000} km / ${SURFACE_VISIBILITY_BANDS_M.reduced / 1000} km`,
      '0.9 mi / 3 mi'
    ]);
  });
  it('have round steps for dials', () => {
    expect([metric, imperial].map(({ wind, turns }) => wind(5 * turns.wind))).toEqual(['5', '5']);
    expect([metric, imperial].map(({ climb, turns }) => climb(3 * turns.climb))).toEqual(['0.3', '60']);
    expect([metric.up(3 * metric.turns.height), imperial.up(3 * imperial.turns.height)]).toEqual(['150', '300']);
    expect(formatter({ ...METRIC, wind: 'm/s' }).turns.wind).toBe(0.5);
  });
  it('have round speeds for half a feather, a full one and a flag of a barb', () => {
    const speeds = UNITS.wind.map(unit => {
      const { wind, halfFeather } = formatter({ ...METRIC, wind: unit });
      return [1, 2, 10].map(count => wind(count * halfFeather));
    });
    expect(speeds).toEqual([
      ['10', '20', '100'],
      ['5', '10', '50'],
      ['2.5', '5.0', '25.0']
    ]);
  });
  it('have finer steps for small differences in height only', () => {
    expect([18, 204, 1043].map(metric.up)).toEqual(['20', '205', '1040']);
    expect([18, 204, 1043].map(imperial.up)).toEqual(['60', '670', '3400']);
  });
  it('have lines at round temperatures, but none beside the freezing level', () => {
    const [celsius, fahrenheit] = [metric, imperial].map(({ isotherms }) =>
      isotherms.slice(6, 12).map(({ text }) => text)
    );
    expect(celsius).toEqual(['-10°', '-5°', '5°', '10°', '15°', '20°']);
    expect(fahrenheit).toEqual(['20°', '40°', '50°', '60°', '70°', '80°']);
    expect(imperial.isotherms.find(({ isMain }) => isMain)).toMatchObject({ text: '-40°', level: -40 });
  });
  it('have ticks at round heights', () => {
    expect([400, 700, 1500].map(apart => metric.ticks(900, 3100, apart))).toEqual([
      [1000, 1500, 2000, 2500, 3000],
      [1000, 2000, 3000],
      [2000]
    ]);
    expect([300, 400].map(apart => imperial.ticks(900, 3100, apart).map(imperial.axis))).toEqual([
      ['3k', '4k', '5k', '6k', '7k', '8k', '9k', '10k'],
      ['4k', '6k', '8k', '10k']
    ]);
    expect(metric.lowTicks.map(metric.up)).toEqual(['100', '300', '500', '1000', '2000']);
    expect(imperial.lowTicks.map(imperial.up)).toEqual(['300', '1000', '1500', '3000', '6000']);
  });
});
