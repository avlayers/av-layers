import { describe, expect, it } from 'vitest';
import { hour, levelsAt } from '../../test/make.ts';
import { dateOf, raw } from '../../test/skies.ts';
import { readServed } from '../../test/served.ts';
import { airAt } from './column.ts';
import { groundAir } from './ground.ts';

/** Air that cools 6 °C per km from 20 °C at sea level, its dew point 0 °C. */
const AIR = levelsAt(...[500, 1500, 2500, 3500].map(z => [z, 20 - 0.006 * z, 0] as const));
/** Over a ground of the model at 1,000 m with 15 °C and a dew point of 5 °C. */
const air = (z: number, temp: number | null = 15, dew: number | null = 5) =>
  groundAir(hour(13, { ground: 1000, temp, dew, levels: AIR }), z);
const at = (z: number, temp: number | null = 15): number | null => air(z, temp).temp;

describe('the temperature at the ground of a launch', () => {
  it('is that of the forecast at its own ground', () => {
    expect(at(1000)).toBeCloseTo(15, 6);
  });
  it("cools like the free air above it, its 1 °C over that air fading out over 300 m, and below it warms along the lapse of its lowest 300 m", () => {
    expect(at(1150)).toBeCloseTo(15 - 0.9 - 0.5, 6);
    expect(at(1300)).toBeCloseTo(15 - 1.8 - 1, 6);
    expect(at(2100)).toBeCloseTo(15 - 6.6 - 1, 6);
    const lowest = (15 - airAt(hour(13, { ground: 1000, temp: 15, levels: AIR }), 1300)!.temp) / 298;
    expect(lowest).toBeGreaterThan(0.006);
    expect(at(600)).toBeCloseTo(15 + 400 * lowest, 6);
  });
  it('over a cold pool reaches the warm nose above it, so a ridge launch in it is not frozen', () => {
    const nose = hour(5, { ground: 600, temp: -1, dew: -2, levels: levelsAt([800, 3, 1], [1000, 3, 1], [1500, 0, -3]) });
    expect(groundAir(nose, 600)).toEqual({ temp: -1, dew: -2 });
    expect(groundAir(nose, 750).temp).toBeCloseTo(3 - 4 * 0.5, 6);
    expect(groundAir(nose, 900)).toEqual({ temp: 3, dew: 1 });
    expect(groundAir(nose, 1000)).toEqual({ temp: 3, dew: 1 });
  });
  it('below its ground warms no less than not at all and no more than dry adiabatically', () => {
    const below = (levels: ReturnType<typeof levelsAt>) =>
      groundAir(hour(5, { ground: 1000, temp: 15, levels }), 600).temp;
    /* a cold pool, 3 °C warmer 300 m up */
    expect(below(levelsAt([1300, 18, 0], [2000, 14, 0]))).toBeCloseTo(15, 6);
    /* cooling faster than dry, as over a heated ground */
    expect(below(levelsAt([1300, 10, 0], [2000, 5, 0]))).toBeCloseTo(15 + 3.92, 6);
    /* dry where the profile does not reach 300 m */
    expect(below(levelsAt([1050, 14.9, 0], [1100, 14.8, 0]))).toBeCloseTo(15 + 3.92, 6);
  });
  it('is that of the forecast without a profile, and unknown far below its ground', () => {
    expect(groundAir(hour(13, { ground: 1000, temp: 15, levels: [] }), 1400).temp).toBe(15);
    expect(at(1400, null)).toBeNull();
    expect(air(-1)).toEqual({ temp: null, dew: null });
    expect(air(0).temp! - 15).toBeCloseTo((at(600)! - 15) * 2.5, 6);
  });
});

describe('the dew point at the ground of a launch', () => {
  it('is that of the forecast at its own ground', () => {
    expect(air(1000).dew).toBeCloseTo(5, 1);
  });
  it('keeps its mixing ratio below that ground, rising about 1.8 °C a kilometre', () => {
    const rise = air(600).dew! - 5;
    expect(rise).toBeGreaterThan(0.6);
    expect(rise).toBeLessThan(0.8);
    expect(air(0).dew! - 5).toBeCloseTo(1.8, 0);
  });
  it("is never above the temperature, and unknown without the forecast's", () => {
    const wet = levelsAt([1500, 9, 10], [2500, 3, 4]);
    const above = groundAir(hour(13, { ground: 1000, temp: 12, dew: 12, levels: wet }), 1500);
    expect(above.dew).toBe(above.temp);
    expect(air(600, 15, null).dew).toBeNull();
  });
  it("stays the forecast's with the temperature where too few levels move it", () => {
    expect(groundAir(hour(5, { ground: 1000, temp: 6, dew: 5, levels: [] }), 400)).toEqual({ temp: 6, dew: 5 });
  });
});

describe('the air at a valley launch on recorded days', () => {
  it.each(['wanaka', 'mystic'])("%s has a dew point at every daylight hour, a little above the model's", id => {
    const day = raw(id);
    // The launch of the recorded day: its fine terrain.
    const site = new Map(
      day.hours.map(served => [Date.parse(served.validAt), (served as { fineTerrainM?: number }).fineTerrainM!])
    );
    const hours = readServed(day, dateOf(day)).filter(one => one.hour >= 9 && one.hour <= 18);
    expect(hours.length).toBeGreaterThan(5);
    for (const one of hours) {
      const z = site.get(one.validAt)!;
      const { temp, dew } = groundAir(one, z);
      expect(one.ground - z, id).toBeGreaterThan(250);
      // The profile has no dew point this far below its ground.
      expect(airAt(one, z)?.dew ?? null).toBeNull();
      expect(dew! - one.dew!).toBeGreaterThan(0.4);
      expect(dew! - one.dew!).toBeLessThan(0.9);
      expect(dew!).toBeLessThanOrEqual(temp!);
    }
  });
});
