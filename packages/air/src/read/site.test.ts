import { describe, expect, it } from 'vitest';
import { hour, levelsAt } from '../../test/make.ts';
import { read } from './index.ts';
import { readAt } from './site.ts';

/** Rain from a model ground at 777 m, 0.5 °C there, under air that cools faster than dry: snow at the model's ground. */
const cold = hour(3, {
  ground: 777,
  temp: 0.5,
  dew: 0,
  rain: 2,
  levels: levelsAt([1100, -3, -4], [1600, -8, -9], [2500, -16, -17])
});

describe('rain, sleet or snow at a launch', () => {
  it("is the model's at its ground, and where the air at the launch is unknown", () => {
    expect(read(cold).precipitation?.kind).toBe('snow');
    expect(readAt(cold, 777)).toBe(read(cold));
    expect(readAt(cold, 777 - 1001)).toBe(read(cold));
    /* above it where the profile has no dew point, though the model's ground has one */
    const dewless = hour(3, { ...cold, levels: cold.levels.map(level => ({ ...level, dew: null })) });
    expect(readAt(dewless, 1000)).toBe(read(dewless));
  });
  it("is rain at a warmer launch below, with snow melting between the launch and the model's ground", () => {
    const at = readAt(cold, 340).precipitation!;
    expect(at.kind).toBe('rain');
    expect(at.melts).toBeGreaterThan(340);
    expect(at.melts).toBeLessThan(777);
    /* only the kind and where it melts are the launch's */
    expect({ ...at, kind: 'snow', melts: null }).toEqual(read(cold).precipitation);
    expect(readAt(cold, 340)).toBe(readAt(cold, 340));
  });
  it("leaves out a warm layer below a launch above the model's ground", () => {
    /* freezing at the model's ground under a warm layer at 800 m: freezing rain there */
    const nose = hour(3, {
      ground: 600,
      temp: -1,
      dew: -1.5,
      rain: 2,
      levels: levelsAt([800, 2, 1.5], [1200, -3, -3.5], [2000, -8, -8.5])
    });
    expect(read(nose).precipitation?.kind).toBe('freezing-rain');
    expect(readAt(nose, 1000).precipitation?.kind).toBe('snow');
  });
});
