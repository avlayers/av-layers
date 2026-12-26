/** Rules that hold for every call, checked with hundreds of random hours. */
import { describe, expect, it } from 'vitest';
import type { Hour, Level } from '@av/sky';
import { LOOSE, STRICT } from '../../test/limits.ts';
import { CLEAR, field, judge, noon, QUIET, slope } from '../../test/noon.ts';
import type { Spot } from '../facts.ts';
import { DEFAULT_LIMITS, kmh, type Limits } from '../limits.ts';
import { RANK, type Call } from './index.ts';

/** Pseudo-random numbers with a fixed seed. */
function dice(seed: number) {
  let state = seed;
  const roll = (): number => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
  return {
    between: (low: number, high: number): number => low + roll() * (high - low),
    one: <T>(of: readonly T[]): T => of[Math.floor(roll() * of.length)]!
  };
}
interface Case {
  readonly hour: Hour;
  readonly at: Spot;
  readonly limits: Limits;
}
const CASES = Array.from({ length: 400 }, (_, i): Case => {
  const { between, one } = dice(i * 7919 + 1);
  const wet = one([[], [], [[between(1050, 2500), between(2500, 6000)]]] as const) as [number, number][];
  const share = (): number => one([0, 0.2, 0.4, 0.6, 1]);
  const speed = between(0, 30);
  const hour = noon({
    from: between(0, 360),
    speed,
    aloft: between(0, 60),
    aloftFrom: between(0, 360),
    wet,
    gust: kmh(speed * between(0.8, 1.8)),
    rain: one([0, 0, 0, 0.1, 0.5, 3]),
    storm: one([0, 0, 0, 0, 1, 2]),
    risks: { ...QUIET, storm: one([0, 0, 0, 1, 2]), grows: one([false, false, true]), wind: one([0, 0, 1, 2]) },
    cover: { all: share(), low: share(), mid: share(), high: share() },
    lift: {
      top: 3000,
      climb: between(0, 4),
      base: between(1000, 3000),
      cloudTop: null,
      clouds: one(['none', 'cumulus', 'spread'])
    }
  });
  const alt = Math.round(between(700, 3200));
  return {
    hour,
    at: one([slope({ alt }), slope({ alt, guessed: true }), field({ alt })]),
    limits: one([STRICT, DEFAULT_LIMITS, LOOSE])
  };
});
const callOf = ({ hour, at, limits }: Case, change: Partial<Case> = {}): Call =>
  judge(change.hour ?? hour, { at: change.at ?? at, limits: change.limits ?? limits, around: CLEAR });
const isGreen = ({ verdict, soft }: Call): boolean => verdict === 'ok' && !soft;

const levelsWithout = (hour: Hour, gap: Partial<Level>): readonly Level[] =>
  hour.levels.map(level => ({ ...level, ...gap }));
const LOSSES: Readonly<Record<string, (hour: Hour) => Partial<Hour>>> = {
  rain: () => ({ rain: null }),
  storms: () => ({ storm: null }),
  'the checks of the forecast': () => ({ risks: null }),
  gusts: () => ({ gust: null }),
  'the wind at the ground': () => ({ u: null, v: null }),
  'the winds above': hour => ({ levels: levelsWithout(hour, { u: null, v: null }) }),
  humidity: hour => ({ dew: null, levels: levelsWithout(hour, { dew: null }) }),
  'the profile': () => ({ levels: [] }),
  cover: () => ({ cover: { all: null, low: null, mid: null, high: null } }),
  climbs: hour => ({ lift: { ...hour.lift, climb: null } })
};
describe('missing data never improve a call', () => {
  it.each(Object.entries(LOSSES))('%s', (_name, lose) => {
    for (const one of CASES) {
      const after = callOf(one, { hour: { ...one.hour, ...lose(one.hour) } });
      if (isGreen(after)) expect(isGreen(callOf(one)), JSON.stringify(one.hour)).toBe(true);
    }
  });
});

const faster = (hour: Hour, times: number): Partial<Hour> => ({
  u: hour.u! * times,
  v: hour.v! * times,
  levels: hour.levels.map(level => ({ ...level, u: level.u! * times, v: level.v! * times }))
});
const WORSE: Readonly<Record<string, (one: Case) => Partial<Case>>> = {
  'more wind': ({ hour }) => ({ hour: { ...hour, ...faster(hour, 1.5) } }),
  'stronger gusts': ({ hour }) => ({ hour: { ...hour, gust: hour.gust! * 1.5 } }),
  'more rain': ({ hour }) => ({ hour: { ...hour, rain: hour.rain! + 0.6 } }),
  'a storm': ({ hour }) => ({ hour: { ...hour, storm: 2 } }),
  'lower cumulus': ({ hour }) => ({ hour: { ...hour, lift: { ...hour.lift, base: hour.lift.base! - 700 } } }),
  'stricter limits': ({ limits }) => ({
    limits: { wind: limits.wind / 2, gust: limits.gust / 2, land: limits.land, climb: 1, gap: limits.gap + 200 }
  })
};
describe('worse values never improve a call', () => {
  it.each(Object.entries(WORSE))('%s', (_name, worsen) => {
    for (const one of CASES) {
      const [before, after] = [callOf(one), callOf(one, worsen(one))];
      expect(RANK[after.verdict], JSON.stringify([before.reason, after.reason, one])).toBeGreaterThanOrEqual(
        RANK[before.verdict]
      );
    }
  });
});
