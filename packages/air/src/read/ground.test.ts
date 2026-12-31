import { describe, expect, it } from 'vitest';
import { hour, levelsAt } from '../../test/make.ts';
import { groundTemp } from './ground.ts';

/** Air that cools 6 °C per km from 20 °C at sea level. */
const AIR = levelsAt(...[500, 1500, 2500, 3500].map(z => [z, 20 - 0.006 * z, 0] as const));
/** Over a ground of the model at 1,000 m with 15 °C. */
const at = (z: number, temp: number | null = 15): number | null =>
  groundTemp(hour(13, { ground: 1000, temp, levels: AIR }), z);

describe('the temperature at the ground of a launch', () => {
  it('is that of the forecast at its own ground', () => {
    expect(at(1000)).toBeCloseTo(15, 6);
  });
  it('cools like the free air above it, and warms dry adiabatically below it', () => {
    expect(at(1400)).toBeCloseTo(15 - 2.4, 6);
    expect(at(2100)).toBeCloseTo(15 - 6.6, 6);
    expect(at(600)).toBeCloseTo(15 + 3.9, 1);
  });
  it('is that of the forecast far below its ground, and without a profile', () => {
    expect(at(-1)).toBe(15);
    expect(groundTemp(hour(13, { ground: 1000, temp: 15, levels: [] }), 1400)).toBe(15);
    expect(at(1400, null)).toBeNull();
  });
});
