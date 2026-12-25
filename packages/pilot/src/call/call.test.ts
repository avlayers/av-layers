import { describe, expect, it } from 'vitest';
import type { Hour, Risks } from '@av/sky';
import { CLEAR, field, judge, noon, QUIET, say, slope } from '../../test/noon.ts';
import { facts } from '../facts.ts';
import { kmh, PILOTS } from '../limits.ts';
import { longest, REASONS } from './index.ts';

describe('the call', () => {
  it('is yes on a quiet noon', () => {
    expect(say(noon())).toBe('ok');
  });
  it.each<readonly [string, Hour]>([
    ['no storm', noon({ storm: 2 })],
    ['no rain', noon({ rain: 1.5 })],
    ['care showers', noon({ rain: 0.4 })],
    ['care wind', noon({ speed: 27, gust: kmh(30) })],
    ['no wind-far', noon({ speed: 40, gust: kmh(41) })],
    ['care gust', noon({ gust: kmh(35) })],
    ['no gust-far', noon({ gust: kmh(46) })],
    ['no behind', noon({ from: 225, speed: 14 })],
    ['no across', noon({ from: 135, speed: 14 })],
    ['no lee', noon({ aloftFrom: 225, aloft: 30 })],
    ['care strong', noon({ lift: { ...noon().lift, climb: 4 } })],
    ['no dark', { ...noon(), at: Date.UTC(2026, 7, 15, 22) }]
  ])('names what stops the pilot: %s', (said, hour) => {
    expect(say(hour)).toBe(said);
  });
  it.each<readonly [string, Partial<Risks>]>([
    ['no storm-near', { storm: 2 }],
    ['care storm-near', { storm: 1 }],
    ['care storm-grow', { grows: true }],
    ['no showers', { showers: true, grows: true }],
    ['no aloft', { wind: 2 }],
    ['care aloft', { wind: 1 }],
    ['care low-cloud', { lowCloud: true }]
  ])('hears what the forecast itself warns of: %s', (said, risks) => {
    expect(say(noon({ risks: { ...QUIET, ...risks } }))).toBe(said);
  });
  it('puts the worst first: a failed check beats everything good', () => {
    expect(say(noon({ storm: 3, rain: 0.4, gust: kmh(35) }))).toBe('no storm');
  });
  it('looks at the landing and the airspace where it knows them', () => {
    const around = (change: Parameters<typeof judge>[1] & object) => say(noon(), change);
    expect(around({ around: { ...CLEAR, landing: kmh(28) } })).toBe('care landing');
    expect(around({ around: { ...CLEAR, landing: kmh(45) } })).toBe('no landing-far');
    expect(around({ around: { shut: { kind: 'ctl' } } })).toBe('care airspace');
    expect(around({ around: { shut: { kind: 'nogo' } } })).toBe('no airspace');
  });
  it('never opens a closed launch, and does not judge one that may be', () => {
    expect(say(noon(), { at: slope({ closed: true }) })).toBe('no closed');
    expect(say(noon(), { at: slope({ closed: null }) })).toBe('unknown unlisted');
  });
  it('has four words at most for every reason', () => {
    for (const { name } of Object.values(REASONS)) expect(name.split(' ').length, name).toBeLessThanOrEqual(4);
  });
});

describe('something unknown never reads as fine', () => {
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
    ['storm-unchecked', { storm: null }],
    ['climb-unchecked', { lift: { ...noon().lift, climb: null } }],
    ['aloft-unchecked', { levels: noon().levels.filter(({ z }) => z < 2000) }]
  ])('the edge is dashed and says why: %s', (reason, change) => {
    expect(say(noon(change))).toBe(`ok? ${reason}`);
  });
  it('around the launch too', () => {
    expect(say(noon(), { around: {} })).toBe('ok? air-unchecked');
    expect(say(noon(), { around: { ...CLEAR, landing: null } })).toBe('ok? landing-unchecked');
    expect(say(noon(), { at: slope({ guessed: true }) })).toBe('ok? lee-unchecked');
  });
  it('on a tow field the wind a line has to cross', () => {
    const { checks, soft } = judge(noon({ levels: noon().levels.slice(0, 1) }), { at: field() });
    expect(checks.find(({ id }) => id === 'shear')).toMatchObject({ verdict: 'unknown', reason: 'jump-unchecked' });
    expect(soft).toBe(true);
  });
  it('and a day only the global model reaches is dashed as a whole', () => {
    expect(say(noon({ outlook: true }))).toBe('ok?');
  });
});

it('is stricter for a student than for a cross-country pilot', () => {
  const windy = noon({ speed: 17, gust: kmh(23) });
  expect(say(windy, { limits: PILOTS.student })).toBe('care gust');
  expect(say(windy, { limits: PILOTS.xc })).toBe('ok');
});
it('gives the hour on the screen its own light, whatever hour the forecast stands for', () => {
  const evening = noon({ at: Date.UTC(2026, 2, 24, 18) });
  expect(facts(evening, slope()).dark).toBe(false);
  expect(facts(evening, slope(), Date.UTC(2026, 2, 24, 19)).dark).toBe(true);
});
it('finds the longest run of hours', () => {
  const verdicts = { o: 'ok', c: 'care', n: 'no' } as const;
  const day = [...'nnoocoooon'].map(
    (letter, i) => [6 + i, { verdict: verdicts[letter as keyof typeof verdicts] }] as const
  );
  expect(longest(day, 'ok')).toEqual([11, 14]);
  expect(longest(day, 'unknown')).toBeNull();
});
