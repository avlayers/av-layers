import { describe, expect, it } from 'vitest';
import type { Hour, Risks } from '@av/air';
import { LOOSE, STRICT } from '../../test/limits.ts';
import { blow, field, judge, noon, QUIET, say, slope } from '../../test/noon.ts';
import { bareSpot } from '../bare.ts';
import { airOver, facts } from '../facts.ts';
import { DEFAULT_LIMITS, kmh } from '../limits.ts';
import {
  airCall,
  checkOf,
  isGrounded,
  isWarning,
  longest,
  spansOf,
  RANK,
  REASONS,
  type CheckId,
  type Verdict
} from './index.ts';

describe('the call', () => {
  it('is ok on a calm day at noon', () => {
    expect(say(noon())).toBe('ok');
  });
  it.each<readonly [string, Hour]>([
    ['no storm', noon({ storm: 2 })],
    ['no rain', noon({ rain: 1.5 })],
    ['care light-rain', noon({ rain: 0.4 })],
    ['care wind', noon({ speed: 27, gust: kmh(30) })],
    ['no wind-far', noon({ speed: 40, gust: kmh(41) })],
    ['care gust', noon({ gust: kmh(35) })],
    ['no gust-far', noon({ gust: kmh(46) })],
    ['no behind', noon({ from: 225, speed: 14 })],
    ['no across', noon({ from: 135, speed: 14 })],
    ['no lee', noon({ aloftFrom: 225, aloft: 30 })],
    ['no dark', { ...noon(), at: Date.UTC(2026, 7, 15, 22) }]
  ])('names what stops the pilot: %s', (said, hour) => {
    expect(say(hour)).toBe(said);
  });
  it.each<readonly [string, Partial<Risks>]>([
    ['no storm-near', { storm: 2 }],
    ['care storm-near', { storm: 1 }],
    ['care storm-grow', { grows: true }],
    ['no showers', { showers: 2, grows: true }],
    ['care light-rain', { showers: 1 }],
    ['no aloft', { wind: 2 }],
    ['care aloft', { wind: 1 }],
    ['no gust-near', { gust: 2 }],
    ['care gust-near', { gust: 1 }],
    ['care low-cloud', { lowCloud: true }]
  ])('hears what the forecast itself warns of: %s', (said, risks) => {
    expect(say(noon({ risks: { ...QUIET, ...risks } }))).toBe(said);
  });
  it('is the worst verdict of all checks', () => {
    expect(say(noon({ storm: 3, rain: 0.4, gust: kmh(35) }))).toBe('no storm');
  });
  it('includes the airspace if it is known', () => {
    const around = (change: Parameters<typeof judge>[1] & object) => say(noon(), change);
    expect(around({ around: { airspace: { kind: 'ctl' } } })).toBe('care airspace');
    expect(around({ around: { airspace: { kind: 'nogo' } } })).toBe('no airspace');
  });
  it('in the air includes the airspace there', () => {
    const at = airOver(noon(), slope());
    const flying = (zone: Parameters<typeof airCall>[3]) => airCall(at, 2300, DEFAULT_LIMITS, zone);
    expect([null, { kind: 'ctl' } as const, { kind: 'nogo' } as const, undefined].map(flying)).toEqual([
      { verdict: 'ok', reason: null, soft: false },
      { verdict: 'care', reason: 'airspace', soft: false },
      { verdict: 'no', reason: 'airspace', soft: false },
      { verdict: 'ok', reason: 'air-unchecked', soft: true }
    ]);
  });
  it('for a wing over a place is that of the air, not of a launch there', () => {
    const behind = noon({ from: 225, speed: 15 });
    const wing = slope({ aloft: 2300 });
    expect([say(behind), say(behind, { at: wing })]).toEqual(['no behind', 'ok']);
    expect(say(behind, { at: wing, around: { airspace: { kind: 'ctl' } } })).toBe('care airspace');
  });
  it('is a no for a closed launch, and that of the weather, incomplete, if this is not known', () => {
    expect(say(noon(), { at: slope({ closed: true }) })).toBe('no closed');
    expect(say(noon(), { at: slope({ closed: null }) })).toBe('ok? unlisted');
    expect(say(noon({ storm: 3 }), { at: slope({ closed: null }) })).toBe('no storm');
  });
  it('is marginal up to 1.35 times a lower limit of the pilot, compared in whole km/h', () => {
    const limits = { ...DEFAULT_LIMITS, wind: kmh(15) };
    const windy = (speed: number): string => say(noon({ speed, gust: kmh(speed + 1) }), { limits });
    expect([20, 21].map(windy)).toEqual(['care wind', 'no wind-far']);
  });
  it('has no lift for anybody in an hour of rain', () => {
    expect([noon(), noon({ rain: 3 })].map(hour => isGrounded(facts(hour, slope())))).toEqual([false, true]);
  });
  it('has at most four words for every reason', () => {
    for (const { name } of Object.values(REASONS)) expect(name.split(' ').length, name).toBeLessThanOrEqual(4);
  });
});

describe('the value of a check', () => {
  type Judged = Parameters<typeof judge>[1] & object;
  it.each<readonly [CheckId, number, Hour, Judged]>([
    ['wind', 30, noon({ speed: 30 }), {}],
    ['gust', 45, noon({ gust: kmh(45) }), {}],
    ['aloft', 55, noon({ aloft: 55 }), {}],
    ['lee', 40, noon({ aloftFrom: 225, aloft: 40 }), {}],
    [
      'shear',
      30,
      noon({
        speed: 0,
        aloft: 0,
        levels: noon().levels.map(level => ({ ...level, ...blow(45, level.z > 1200 ? 30 : 0) }))
      }),
      { at: field({ alt: 1000 }) }
    ]
  ])('%s is the wind that decided', (id, wind, hour, judged) => {
    const { verdict, value } = checkOf(judge(hour, judged), [id])!;
    expect(isWarning(verdict)).toBe(true);
    expect(value).toBeCloseTo(kmh(wind));
  });
  it('is missing for a warning of the forecast, which is about the area', () => {
    const warned = judge(noon({ risks: { ...QUIET, gust: 2, wind: 2 } }));
    for (const id of ['gust', 'aloft'] as const) {
      const check = checkOf(warned, [id])!;
      expect([check.verdict, 'value' in check], id).toEqual(['no', false]);
    }
  });
});

describe('missing data', () => {
  it.each<readonly [string, Partial<Hour>]>([
    ['rain', { rain: null }],
    ['rain, whatever the storms do', { rain: null, risks: { ...QUIET, storm: 1 } }],
    ['wind', { levels: [], u: null, v: null }],
    ['cloud', { cover: { all: null, low: null, mid: null, high: null } }]
  ])('without %s there is no call', (_name, change) => {
    expect(say(noon(change))).toBe('unknown missing');
  });
  it.each<readonly [string, Partial<Hour>]>([
    ['gust-unchecked', { gust: null }],
    ['storm-unchecked', { risks: null }],
    ['storm-unchecked', { risks: { ...QUIET, storm: null } }],
    ['storm-unchecked', { storm: null }],
    ['aloft-unchecked', { levels: noon().levels.filter(({ z }) => z < 2000) }],
    ['aloft-unchecked', { risks: { ...QUIET, wind: null } }]
  ])('the edge is dashed and says why: %s', (reason, change) => {
    expect(say(noon(change))).toBe(`ok? ${reason}`);
  });
  it('around the launch make a call incomplete', () => {
    expect(say(noon(), { around: {} })).toBe('ok? air-unchecked');
    expect(say(noon(), { at: slope({ guessed: true }) })).toBe('ok? lee-unchecked');
    /* without directions of the launch no wind is a tailwind */
    const listed = bareSpot(slope());
    expect(say(noon(), { at: listed })).toBe('ok? sector-unlisted');
    expect(say(noon({ from: 315, speed: 14 }), { at: listed })).toBe('ok? sector-unlisted');
    expect(say(noon({ speed: 60 }), { at: listed })).toMatch(/^no/);
  });
  it('at a tow field include the wind along the line', () => {
    const { checks, soft } = judge(noon({ levels: noon().levels.slice(0, 1) }), { at: field() });
    expect(checks.find(({ id }) => id === 'shear')).toMatchObject({ verdict: 'unknown', reason: 'jump-unchecked' });
    expect(soft).toBe(true);
  });
  it('with only the global model make a call incomplete, unless it is a no', () => {
    expect([say(noon({ rough: 'outlook' })), say(noon({ rough: 'nearby' }))]).toEqual(['ok? outlook', 'ok? nearby']);
    expect(say(noon({ rough: 'outlook', gust: kmh(35) }))).toBe('care? gust');
    expect(say(noon({ rough: 'outlook', storm: 2 }))).toBe('no storm');
  });
  it('in an outlook hour without rain keep the verdict of the other checks and name the rain', () => {
    const unread = { rough: 'outlook', rain: null, gust: null } as const;
    expect(say(noon(unread))).toBe('ok? rain-unchecked');
    expect(say(noon({ ...unread, storm: 2 }))).toBe('no storm');
    expect(say(noon({ ...unread, risks: { ...QUIET, showers: 2 } }))).toBe('no showers');
    expect(say(noon({ ...unread, risks: { ...QUIET, gust: 2 } }))).toBe('no gust-near');
  });
});

it('the call is stricter for a student than for a cross-country pilot', () => {
  const windy = noon({ speed: 17, gust: kmh(23) });
  expect(say(windy, { limits: STRICT })).toBe('care gust');
  expect(say(windy, { limits: LOOSE })).toBe('ok');
});
it('the day ends with the daylight at the place', () => {
  const evening = (hour: number) => facts(noon({ at: Date.UTC(2026, 2, 24, hour) }), slope()).light;
  expect([evening(17), evening(18), evening(19)]).toEqual(['day', 'dusk', 'dark']);
});
it('finds every run of hours, and the longest one, the first of two equal ones', () => {
  const verdicts = { o: 'ok', c: 'care', n: 'no' } as const;
  const hoursOf = (letters: string) =>
    [...letters].map((letter, i) => [6 + i, { verdict: verdicts[letter as keyof typeof verdicts] }] as const);
  const longestOf = (letters: string, of: Verdict = 'ok') => longest(hoursOf(letters), of);
  expect(spansOf(hoursOf('onoocooo'), 'ok')).toEqual([
    [6, 6],
    [8, 9],
    [11, 13]
  ]);
  expect(longestOf('nnoocoooon')).toEqual([11, 14]);
  expect(longestOf('ooonoocoo')).toEqual([6, 8]);
  expect(longestOf('nnooco', 'unknown')).toBeNull();
});
it('has its verdicts in an order, with two of them as warnings', () => {
  const verdicts = ['ok', 'care', 'no', 'unknown'] as const;
  expect(verdicts.filter(isWarning)).toEqual(['care', 'no']);
  expect(verdicts.toSorted((a, b) => RANK[a] - RANK[b])).toEqual(verdicts);
});
