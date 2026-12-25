import assert from 'node:assert/strict';
import { test } from 'vitest';
import { probe, read, readDay, topicOf, windAt, WORDS, type Kind } from '../src/index.ts';
import { EDGES, hour } from './make.ts';
import { readServed } from './served.ts';
import { EXAMPLES, raw } from './skies.ts';

const dayOf = (id: string) => {
  const e = EXAMPLES.find(q => q.id === id);
  assert.ok(e, id);
  return readDay(e.hours);
};
const edge = (id: string) => readDay(EDGES[id][1]);
const has = (d: ReturnType<typeof readDay>, kind: Kind, fact?: (f: Record<string, unknown>) => boolean) =>
  d.features.some(t => t.kind === kind && (!fact || fact(t.facts)));

test('missing values stay missing', () => {
  const f = raw('annecy');
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: f.site.timeZone }).format(new Date(f.hours[8].validAt));
  const clean = readServed(f, day);
  assert.ok(clean.length > 10);
  for (const h of clean) for (const v of [h.sight, h.gust, h.cover.high]) assert.ok(v === null || Number.isFinite(v));
  const a = read(EDGES['no-wind'][1][5]);
  assert.equal(windAt(a.hour, 1200), null);
  assert.ok(a.missing.has('wind') && a.missing.has('gust'));
  assert.ok(read(EDGES['no-cloud-data'][1][5]).missing.has('cloud'));
  assert.ok(read(EDGES['no-levels'][1][5]).missing.has('levels'));
});
test('each example day is read as intended', () => {
  assert.ok(has(dayOf('inversion-cap'), 'inversion', f => (f.strength as number) > 0.75));
  assert.ok(!has(dayOf('blue-day'), 'cumulus'));
  assert.ok(has(dayOf('cumulus-streets'), 'cumulus', f => f.kind === 'cumulus'));
  for (const id of ['overdevelopment', 'cu-under-deck', 'humid-popcorn', 'cold-front'])
    assert.ok(has(dayOf(id), 'storm'), id);
  for (const id of ['blue-day', 'spring-thermic', 'stable-winter', 'inversion-cap'])
    assert.ok(!has(dayOf(id), 'storm') && !has(dayOf(id), 'rain'), id);
  assert.ok(has(dayOf('cold-front'), 'front'));
  assert.ok(has(dayOf('sea-breeze'), 'breeze'));
  assert.ok(has(dayOf('mountain-wave'), 'wave'));
  assert.ok(has(dayOf('stratus-overcast'), 'deck'));
  assert.ok(has(dayOf('fog-burnoff'), 'fog'));
  assert.ok(!has(dayOf('stratus-overcast'), 'lift'));
});
test('fog clears before the lift starts', () => {
  const d = dayOf('fog-burnoff');
  const fog = d.features.find(t => t.kind === 'fog')!;
  const lift = d.features.find(t => t.kind === 'lift')!;
  assert.ok(fog.hours.at(-1)! < lift.hours[0]);
});
test('the edge cases are recognised', () => {
  assert.ok(has(edge('freezing-rain'), 'freezing-rain'));
  assert.ok(has(edge('freezing-rain'), 'deck'), 'rain cloud that reaches the ground is still cloud');
  assert.ok(!has(edge('freezing-rain'), 'fog'));
  assert.ok(has(edge('sleet'), 'sleet'));
  assert.ok(has(edge('snow-showers'), 'snow'));
  assert.ok(has(edge('dry-lightning'), 'storm', f => f.dry === true));
  assert.ok(has(edge('haze'), 'haze'));
  assert.ok(has(edge('high-cloud'), 'high-cloud'));
  assert.ok(has(edge('outflow'), 'outflow'));
  assert.ok(!has(edge('outflow'), 'front'));
  assert.deepEqual(edge('empty'), { airs: [], features: [] });
});
test('lift ends below a closed layer', () => {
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
  const a = read(h);
  assert.ok(a.lift);
  assert.ok(a.lift.top < 1650, `top ${a.lift.top}`);
});
test('three-hour steps are joined, a gap of half a day is not', () => {
  assert.equal(edge('far-ahead').features.filter(t => t.kind === 'lift').length, 1);
  const d = readDay([hour(9), hour(10), hour(16), hour(17)]);
  assert.equal(d.features.filter(t => t.kind === 'lift').length, 2);
});
test('a probe returns what is drawn at its position', () => {
  const a = read(hour(13));
  const p = probe(a, 1500);
  assert.ok(p.kinds.includes('lift') && p.climb === 1.8 && p.wind && p.temp !== null && p.rh! > 0 && p.rh! <= 1);
  const above = probe(a, 5000);
  assert.equal(above.climb, null);
  assert.ok(!above.kinds.includes('lift'));
  assert.equal(probe(read(EDGES['no-levels'][1][5]), 3000).temp, null);
});
test('every topic has a name and an explanation', () => {
  for (const d of [...EXAMPLES.map(e => readDay(e.hours)), ...Object.values(EDGES).map(e => readDay(e[1]))])
    for (const t of d.features) {
      const w = WORDS[topicOf(t.kind, t.facts)];
      assert.ok(w && w.name && w.see && w.means && w.how, t.kind);
    }
});
test('two inversions in one hour keep their own strengths', () => {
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
  const inversions = readDay(hours).features.filter(({ kind }) => kind === 'inversion');
  assert.deepEqual(
    inversions.map(({ facts }) => facts.strength),
    [0.25, 1]
  );
});
