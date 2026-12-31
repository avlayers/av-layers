import { describe, expect, it } from 'vitest';
import { verdictOf, type Hour, type Wind } from '@av/air';
import { LOOSE } from '../../test/limits.ts';
import { blow, field, GROUND, noon, say, slope } from '../../test/noon.ts';
import { facts } from '../facts.ts';
import { DEFAULT_LIMITS, kmh, LIMIT_RANGES } from '../limits.ts';
import { formatter, IMPERIAL, METRIC, UNITS } from '../units.ts';
import { strain, strainIn } from './judge.ts';
import { flyingWindCheck, gustCheck, launchBounds, strainAloft, windVerdict } from './wind.ts';

/** A different wind from this height on, km/h. */
const windFrom = (z: number, from: number, speed: number, hour: Hour = noon()): Hour => ({
  ...hour,
  levels: hour.levels.map(level => (level.z >= z ? { ...level, ...blow(from, speed) } : level))
});

describe('wind and gusts at launch', () => {
  it('have a fixed upper limit unless the pilot has set a higher one', () => {
    const windy = (speed: number, gust: number, wind: number, gusts: number): string =>
      say(noon({ speed, gust: kmh(gust), aloft: 20 }), {
        limits: { ...LOOSE, wind: kmh(wind), gust: kmh(gusts) }
      });
    expect(windy(31, 31, 28, 38)).toBe('care wind');
    expect(windy(33, 33, 28, 38)).toBe('no wind-far');
    expect(windy(25, 43, 28, 38)).toBe('no gust-far');
    expect(windy(33, 40, 36, 44)).toBe('ok');
    expect(windy(33, 46, 36, 44)).toBe('no gust-far');
  });
  it('ignore gusts that are weaker than the wind', () => {
    expect(say(noon({ speed: 22, gust: kmh(12) }))).toBe('ok? gust-unchecked');
    expect(facts(noon({ speed: 22, gust: kmh(12) }), slope()).gust).toBeNull();
  });
  it('have gusts at least as strong as the wind, which is the reason while they are not known', () => {
    const { wind } = facts(noon({ speed: 45, gust: null }), slope());
    const unknown = { gust: null, risks: null };
    const of = (own: Wind | null) => gustCheck({ ...unknown, wind: own }, DEFAULT_LIMITS);
    expect([of(wind), of(null)]).toEqual([
      { verdict: 'no', reason: 'wind-far' },
      { verdict: 'unknown', reason: 'gust-unchecked' }
    ]);
    const steady = { ...LOOSE, wind: kmh(28), gust: kmh(28) };
    expect(say(noon({ speed: 30, gust: null }), { limits: steady })).toBe('care? wind');
    expect(say(noon({ speed: 45, gust: null }))).toBe('no wind-far');
  });
  it('are a no from the limit on, if that is the greatest one', () => {
    const [limit, limits] = [kmh(36), DEFAULT_LIMITS];
    expect([36.4, 36.6].map(speed => strain(kmh(speed), limit, limits, limit))).toEqual([expect.closeTo(1, 1), 2]);
  });
  it('have at most a care for a direction derived from the terrain', () => {
    expect(say(noon({ from: 135, speed: 14 }), { at: slope({ guessed: true }) })).toBe('care? across');
  });
  it('is a tailwind from about 100° to the direction of the slope', () => {
    const from = (degrees: number): string => say(noon({ from: 45 + degrees, speed: 14 }));
    expect([90, 101, 102, 180].map(from)).toEqual(['no across', 'no across', 'no behind', 'no behind']);
  });
  it('is neither across nor behind if it blows up the slope in a possible sector', () => {
    const from = (degrees: number): string => say(noon({ from: 45 + degrees, speed: 14 }));
    expect([0, 45, -45].map(from)).toEqual(['ok', 'care sector-edge', 'care sector-edge']);
  });
  it('may have any direction on a tow field', () => {
    expect(say(noon({ from: 225, speed: 14 }), { at: field() })).toBe('ok');
  });
});

describe('a wind that is not at launch', () => {
  const limits = { ...DEFAULT_LIMITS, wind: kmh(28) };
  it('may be stronger in the air: 8 km/h over the limit for wind, 4 km/h over the one for gusts', () => {
    const own = { ...limits, wind: kmh(25), gust: kmh(32) };
    const flying = (speed: number) => flyingWindCheck({ speed: kmh(speed), from: 0 }, own).verdict;
    expect([33.4, 33.6, 36.4, 36.6].map(flying)).toEqual(['ok', 'care', 'care', 'no']);
    expect(flyingWindCheck(null, own).verdict).toBe('unknown');
  });
  it('is a no for its gusts alone', () => {
    const { gust } = limits;
    expect([gust - 1, gust + 1, gust + kmh(20)].map(gusts => windVerdict(limits, 0, gusts))).toEqual([
      'ok',
      'care',
      'no'
    ]);
  });
  it('has the colour of its check above launch', () => {
    const colour = (speed: number) => verdictOf(strainAloft(DEFAULT_LIMITS)(kmh(speed)));
    const check = (speed: number) => say(noon({ aloft: speed })).split(' ')[0];
    const speeds = [34.4, 34.6, 47, 49.4, 49.6];
    expect(speeds.map(colour)).toEqual(['ok', 'care', 'care', 'care', 'no']);
    expect(speeds.map(check)).toEqual(speeds.map(colour));
  });
});

describe('a wind is compared as it is displayed', () => {
  it.each([
    ['km/h', METRIC, 25.4, 25.6],
    ['mph', IMPERIAL, 26.4, 26.7],
    ['m/s', { ...METRIC, wind: 'm/s' }, 25.0, 25.2]
  ] as const)('in %s', (_name, units, under, over) => {
    const { step, wind } = formatter(units);
    const limits = { ...DEFAULT_LIMITS, step };
    expect(Number(wind(kmh(under)))).toBeLessThanOrEqual(Number(wind(limits.wind)));
    expect(Number(wind(kmh(over)))).toBeGreaterThan(Number(wind(limits.wind)));
    expect([windVerdict(limits, kmh(under), null), windVerdict(limits, kmh(over), null)]).toEqual(['ok', 'care']);
    /* the same speed on the screen is never a care here and a no there */
    const byText = new Map<string, Set<string>>();
    for (let speed = kmh(20); speed < kmh(50); speed += kmh(0.1)) {
      const text = wind(speed);
      byText.set(text, (byText.get(text) ?? new Set()).add(windVerdict(limits, speed, null)));
    }
    expect([...byText].filter(([, verdicts]) => verdicts.size > 1)).toEqual([]);
  });
});

describe('a gust is compared as it is displayed, rounded up', () => {
  it.each(UNITS.wind)('in %s', unit => {
    const { step, gust, wind } = formatter({ ...METRIC, wind: unit });
    const [least, most] = LIMIT_RANGES.gust;
    for (let n = Math.ceil(least / step); n * step <= most; n++) {
      const limits = { wind: least, gust: n * step, step };
      const edges = [n - 0.6, n - 0.4, n, n + 1e-7, n + 1e-5, n + 0.4, n + 0.6].map(steps => steps * step);
      const gusts = [...Array.from({ length: 301 }, (_, i) => i / 10), ...edges];
      const isOver = (ms: number): boolean => Number(gust(ms)) > Number(wind(limits.gust));
      const judged = {
        verdict: (ms: number) => windVerdict(limits, 0, ms),
        check: (ms: number) => gustCheck({ gust: ms, wind: null, risks: null }, limits).verdict,
        colour: (ms: number) => verdictOf(strainIn(ms, launchBounds(limits, 'gust')))
      };
      for (const [name, of] of Object.entries(judged))
        expect(
          gusts.filter(ms => (of(ms) !== 'ok') !== isOver(ms)),
          `${name}, ${wind(limits.gust)}`
        ).toEqual([]);
      /* the same number is never a care here and a no there */
      const said = new Set(gusts.map(ms => `${gust(ms)} ${judged.verdict(ms)}`));
      expect(said.size, wind(limits.gust)).toBe(new Set(gusts.map(gust)).size);
    }
  });
  it('but a mean wind in place of unknown gusts is rounded to the nearest number', () => {
    const limits = { wind: kmh(28), gust: kmh(28) };
    const of = (speed: number, gust: number | null) => [
      windVerdict(limits, kmh(speed), gust),
      gustCheck({ gust, wind: { speed: kmh(speed), from: 0 }, risks: null }, limits).reason
    ];
    expect([of(28.4, null), of(28.6, null), of(28.4, kmh(28.4))]).toEqual([
      ['ok', 'gust-unchecked'],
      ['care', 'wind'],
      ['care', 'gust']
    ]);
  });
});

describe('wind above launch', () => {
  it('is the strongest one up to 750 m above it', () => {
    const jet = (height: number): string => {
      const calm = noon();
      const levels = calm.levels.map(level => (level.z === height ? { ...level, ...blow(45, 55) } : level));
      return say({ ...calm, levels });
    };
    /* launch is at 1,780 m, and the wind at 2,530 m is still that of 2,450 m */
    expect([jet(2100), jet(2800)]).toEqual(['no aloft', 'ok']);
  });
  it('from behind is reported also if the ground of the model is above the launch', () => {
    const high = windFrom(1900, 225, 40, noon({ ground: 1600 }));
    expect(say(high, { at: slope({ alt: 1000 }) })).toBe('no lee');
  });
  it('along a tow line uses the real ground if the ground of the model is higher', () => {
    const sheared = windFrom(GROUND + 250, 225, 30, noon({ aloft: 30, aloftFrom: 225 }));
    expect(say(sheared, { at: field({ alt: GROUND }) })).toBe('care jump');
    expect(say(sheared, { at: field({ alt: GROUND - 300 }) })).toBe('care jump');
  });
});
