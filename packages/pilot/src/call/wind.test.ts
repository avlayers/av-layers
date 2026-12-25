import { describe, expect, it } from 'vitest';
import type { Hour } from '@av/sky';
import { blow, field, GROUND, noon, say, slope } from '../../test/noon.ts';
import { facts } from '../facts.ts';
import { kmh, PILOTS } from '../limits.ts';
import { formatter, IMPERIAL, METRIC } from '../units.ts';
import { windVerdict } from './wind.ts';

/** Another wind from a height on, km/h. */
const windFrom = (z: number, from: number, speed: number, hour: Hour = noon()): Hour => ({
  ...hour,
  levels: hour.levels.map(level => (level.z >= z ? { ...level, ...blow(from, speed) } : level))
});

describe('wind and gusts on launch', () => {
  it('end care at a wind nobody launches in, unless the pilot set the limit higher', () => {
    const windy = (speed: number, gust: number, wind: number, gusts: number): string =>
      say(noon({ speed, gust: kmh(gust), aloft: 20 }), {
        limits: { ...PILOTS.xc, wind: kmh(wind), gust: kmh(gusts) }
      });
    expect(windy(31, 31, 28, 38)).toBe('care wind');
    expect(windy(33, 33, 28, 38)).toBe('no wind-far');
    expect(windy(25, 43, 28, 38)).toBe('no gust-far');
    expect(windy(33, 40, 36, 44)).toBe('ok');
    expect(windy(33, 46, 36, 44)).toBe('no gust-far');
  });
  it('do not know a gust that is weaker than the wind it is said to top', () => {
    expect(say(noon({ speed: 22, gust: kmh(12) }))).toBe('ok? gust-unchecked');
    expect(facts(noon({ speed: 22, gust: kmh(12) }), slope()).gust).toBeNull();
  });
  it('do not forbid by a direction that is only guessed', () => {
    expect(say(noon({ from: 135, speed: 14 }), { at: slope({ guessed: true }) })).toBe('care? across');
  });
  it('may come from anywhere on a tow field', () => {
    expect(say(noon({ from: 225, speed: 14 }), { at: field() })).toBe('ok');
  });
});

describe('a number is judged as it stands on the screen', () => {
  it.each([
    ['km/h', METRIC, 25.4, 25.6],
    ['mph', IMPERIAL, 26.4, 26.7],
    ['kt', { ...METRIC, wind: 'kt' }, 24.9, 25.1],
    ['m/s', { ...METRIC, wind: 'm/s' }, 25.0, 25.2]
  ] as const)('in %s', (_name, units, under, over) => {
    const { steps, wind } = formatter(units);
    const limits = { ...PILOTS.local, steps };
    expect(Number(wind(kmh(under)))).toBeLessThanOrEqual(Number(wind(limits.wind)));
    expect(Number(wind(kmh(over)))).toBeGreaterThan(Number(wind(limits.wind)));
    expect([windVerdict(limits, kmh(under)), windVerdict(limits, kmh(over))]).toEqual(['ok', 'care']);
  });
  it('and so is a climb', () => {
    const climbs = (climb: number): string =>
      say(noon({ lift: { ...noon().lift, climb } }), { limits: { ...PILOTS.xc, climb: 5 } });
    expect([climbs(5.04), climbs(5.06)]).toEqual(['ok', 'care strong']);
  });
});

describe('wind above launch', () => {
  it('counts from 35 km/h, whether or not the forecast warns of it, and forbids from 50', () => {
    expect(say(windFrom(2400, 45, 34))).toBe('ok');
    expect(say(windFrom(2400, 45, 36))).toBe('care aloft');
    expect(say(windFrom(2400, 45, 52))).toBe('no aloft');
  });
  it('is the strongest one on the way up, not the one at one height', () => {
    const jet = noon();
    const levels = jet.levels.map(level => (level.z === 2100 ? { ...level, ...blow(45, 55) } : level));
    expect(say({ ...jet, levels })).toBe('no aloft');
  });
  it('comes over the ridge from behind where the model has its ground above the launch', () => {
    const high = windFrom(1900, 225, 40, noon({ ground: 1600 }));
    expect(say(high, { at: slope({ alt: 1000 }) })).toBe('no lee');
  });
  it('is crossed by a tow line over the real field, where the model has its ground above it', () => {
    const sheared = windFrom(GROUND + 250, 225, 30, noon({ aloft: 30, aloftFrom: 225 }));
    expect(say(sheared, { at: field({ alt: GROUND }) })).toBe('care jump');
    expect(say(sheared, { at: field({ alt: GROUND - 300 }) })).toBe('care jump');
  });
});
