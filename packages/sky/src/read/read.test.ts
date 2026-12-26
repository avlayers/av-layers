import { describe, expect, it } from 'vitest';
import { airWith, EDGES, hour } from '../../test/make.ts';
import { readServed } from '../../test/served.ts';
import { EXAMPLES, raw } from '../../test/skies.ts';
import type { Feature } from '../day/index.ts';
import type { Hour } from '../hour.ts';
import {
  featuresAt,
  probe,
  read,
  readDay,
  topicOf,
  windAt,
  WORDS,
  type Day,
  type Found,
  type Kind,
  type Topic
} from '../index.ts';

const example = (id: string): Day => readDay(EXAMPLES.find(one => one.id === id)!.hours);
const edge = (id: keyof typeof EDGES): Day => readDay(EDGES[id][1]);
const ofKind = <K extends Kind>({ features }: Day, kind: K) =>
  features.filter((one): one is Feature<K> => one.kind === kind);
const has = (day: Day, ...kinds: readonly Kind[]) => kinds.map(kind => ofKind(day, kind).length > 0);

it('missing values stay missing', () => {
  const recorded = raw('annecy');
  const { timeZone } = recorded.site;
  const day = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(recorded.hours[8].validAt));
  const hours = readServed(recorded, day);
  expect(hours.length).toBeGreaterThan(10);
  const values = hours.flatMap(({ sight, gust, cover }) => [sight, gust, cover.high]);
  expect(values.filter(value => value !== null && !Number.isFinite(value))).toEqual([]);
  const missing = (id: keyof typeof EDGES) => read(EDGES[id][1][5]).missing;
  expect([...missing('no-wind')]).toEqual(expect.arrayContaining(['wind', 'gust']));
  expect(windAt(EDGES['no-wind'][1][5], 1200)).toBeNull();
  expect([...missing('no-cloud-data')]).toContain('cloud');
  expect([...missing('no-levels')]).toContain('levels');
});
describe('the example days', () => {
  it.each<readonly [string, Kind]>([
    ['cumulus-streets', 'cumulus'],
    ['overdevelopment', 'storm'],
    ['cu-under-deck', 'storm'],
    ['humid-popcorn', 'storm'],
    ['cold-front', 'storm'],
    ['cold-front', 'front'],
    ['sea-breeze', 'breeze'],
    ['mountain-wave', 'wave'],
    ['stratus-overcast', 'deck'],
    ['fog-burnoff', 'fog']
  ])('%s has %s', (id, kind) => {
    expect(has(example(id), kind)).toEqual([true]);
  });
  it.each<readonly [string, Kind]>([
    ['blue-day', 'cumulus'],
    ['stratus-overcast', 'lift'],
    ...['blue-day', 'spring-thermic', 'stable-winter', 'inversion-cap'].flatMap((id): (readonly [string, Kind])[] => [
      [id, 'storm'],
      [id, 'rain']
    ])
  ])('%s has no %s', (id, kind) => {
    expect(has(example(id), kind)).toEqual([false]);
  });
  it('inversion-cap has a strong inversion', () => {
    const layers = ofKind(example('inversion-cap'), 'inversion').flatMap(feature => feature.layers);
    expect(Math.max(...layers.map(({ strength }) => strength))).toBeGreaterThan(0.75);
  });
  it('fog clears before the lift starts', () => {
    const [fog, lift] = (['fog', 'lift'] as const).map(kind => ofKind(example('fog-burnoff'), kind)[0]);
    expect(fog.hours.at(-1)).toBeLessThan(lift.hours[0]);
  });
});
describe('the rare cases', () => {
  it.each<readonly [keyof typeof EDGES, Kind]>([
    ['freezing-rain', 'freezing-rain'],
    ['freezing-rain', 'deck'],
    ['sleet', 'sleet'],
    ['snow-showers', 'snow'],
    ['dry-lightning', 'storm'],
    ['haze', 'haze'],
    ['high-cloud', 'high-cloud'],
    ['outflow', 'outflow']
  ])('%s has %s', (id, kind) => {
    expect(has(edge(id), kind)).toEqual([true]);
  });
  it('rain cloud on the ground is no fog, an outflow no front, dry lightning is dry', () => {
    expect(has(edge('freezing-rain'), 'fog')).toEqual([false]);
    expect(has(edge('outflow'), 'front')).toEqual([false]);
    expect(ofKind(edge('dry-lightning'), 'storm').flatMap(({ values }) => values)).toContain(1);
  });
  it('a day without hours has nothing', () => {
    expect(edge('empty')).toEqual({ airs: [], features: [] });
  });
});
it('lift ends below a closed layer', () => {
  const h = hour(13, {
    cover: { all: 1, low: 1, mid: 0, high: 0 },
    knots: [
      [60, 18, 8],
      [800, 10.5, 7],
      [900, 9.6, 9.5],
      [1400, 6, 5.9],
      [1600, 7, -8],
      [6000, -25, -45]
    ],
    lift: { top: 2100, climb: 1.2, base: 1500, cloudTop: 2000, clouds: 'spread' }
  });
  expect(read(h).lift!.top).toBeLessThan(1650);
});
it('three-hour steps are joined, a gap of half a day is not', () => {
  expect(ofKind(edge('far-ahead'), 'lift')).toHaveLength(1);
  expect(ofKind(readDay([hour(9), hour(10), hour(16), hour(17)]), 'lift')).toHaveLength(2);
});
it('a probe has the wind and the air at its height', () => {
  const { wind, temp, rh } = probe(read(hour(13)), 1500);
  expect([wind, temp]).not.toContain(null);
  expect(rh).toBeGreaterThan(0);
  expect(rh).toBeLessThanOrEqual(1);
  expect(probe(read(EDGES['no-levels'][1][5]), 3000).temp).toBeNull();
});
const NO_LIFT = { top: null, climb: 0, base: null, cloudTop: null, clouds: 'none' } as const;
const TOWER = { top: 2300, climb: 1.8, base: 2300, cloudTop: 9000, clouds: 'cumulus' } as const;
/** Closed cloud from 1,500 to 1,900 m. */
const CLOSED: Partial<Hour> = {
  lift: NO_LIFT,
  cover: { all: 1, low: 1, mid: 0, high: 0 },
  levels: airWith([[1500, 1900]])
};
/** The topics at a position, most important first. */
const topicsAt = (day: Day, at: number, z: number): readonly Topic[] => featuresAt(day, at, z).map(topicOf);
it('a position has the cloud at its height and hour, and none below, above or beside it', () => {
  const layer = readDay([hour(12, CLOSED), hour(13, { ...CLOSED, cover: { all: 0, low: 0, mid: 0, high: 0 } })]);
  expect([1300, 1700, 2200].map(z => topicsAt(layer, 12, z).includes('deck'))).toEqual([false, true, false]);
  expect([12.5, 12.6].map(at => topicsAt(layer, at, 1700).includes('deck'))).toEqual([true, false]);
  const stormy = readDay([hour(16, { storm: 2, lift: TOWER })]);
  expect([1500, 3000].map(z => topicsAt(stormy, 16, z)[0])).toEqual(['lift', 'storm']);
});
it('a position on a front, in a breeze or in a gust front names it, although thermals or rain are there too', () => {
  const near = (id: string, kind: Kind): readonly Topic[] => {
    const day = readDay(EXAMPLES.find(one => one.id === id)!.hours);
    const { hours, lo, hi } = day.features.find(feature => feature.kind === kind)!;
    return topicsAt(day, hours[0]!, (lo[0]! + hi[0]!) / 2).slice(0, 2);
  };
  expect(near('cold-front', 'front')).toContain('front');
  expect(near('sea-breeze', 'breeze')[0]).toBe('breeze');
});
it('a storm starts at its cloud, at the rain, or at an assumed height', () => {
  const lowest = (more: Partial<Hour>) => ofKind(readDay([hour(16, { storm: 2, ...more })]), 'storm')[0]!.lo[0];
  expect(lowest({ lift: TOWER })).toBe(2300);
  expect(lowest({ ...CLOSED, rain: 2 })).toBeCloseTo(1500, -2);
  expect(lowest({ lift: NO_LIFT })).toBe(2100);
});
it('every topic has a name and an explanation', () => {
  const days = [...EXAMPLES.map(({ hours }) => hours), ...Object.values(EDGES).map(([, hours]) => hours)];
  const topics = new Set(
    days.flatMap(hours =>
      readDay(hours).features.flatMap(({ kind, layers }) => layers.map(layer => topicOf({ kind, layer } as Found)))
    )
  );
  expect(topics.size).toBeGreaterThan(18);
  for (const topic of topics) {
    const { name, see, means, how } = WORDS[topic];
    expect([name, see, means, how].map(Boolean), topic).toEqual([true, true, true, true]);
    /* these are shown without `fill` */
    expect(name + means, topic).not.toContain('{');
  }
});
it('two inversions in one hour keep their own strengths', () => {
  /* 0.7° warmer at 1600 m than at 1500 m, and 5° warmer at 3150 m than at 3000 m */
  const air = [
    [660, 21, 9],
    [1500, 13, 5],
    [1600, 13.7, 3],
    [3000, 2.5, -8],
    [3150, 7.5, -15],
    [5500, -10, -30]
  ];
  const levels = air.map(([z, temp, dew]) => ({ z, temp, dew, u: 2, v: 1, up: 0 }));
  const hours = [10, 11, 12].map(at => hour(at, { levels }));
  const inversions = ofKind(readDay(hours), 'inversion');
  expect(inversions.map(({ layers }) => layers.map(({ strength }) => strength))).toEqual([
    [0.25, 0.25, 0.25],
    [1, 1, 1]
  ]);
});
