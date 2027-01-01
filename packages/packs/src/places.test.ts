import { expect, it } from 'vitest';
import { routeRecord } from '@av/versions';
import { keptRoute, normalizePlace, parseSites, withSite } from './places';

it('shapes a stored place: rounded, wrapped, named, or null', () => {
  expect(normalizePlace({ name: ' Pin ', lat: 45.812344, lon: 186.251234, own: true, wind: 6 })).toEqual({ name: 'Pin', lat: 45.81234, lon: -173.74877, own: true, wind: 6 });
  expect(normalizePlace({ name: '45.000°, 6.000°', lat: 45.0004999996, lon: 6 })).toEqual({ name: '45.001°, 6.000°', lat: 45.0005, lon: 6 });
  for (const raw of [null, 'x', { name: '', lat: 1, lon: 1 }, { name: 'Far', lat: 86, lon: 0 }, { name: 'Text', lat: '1', lon: 1 }]) expect(normalizePlace(raw)).toBeNull();
});

it('parses recent sites, none from bad JSON, and puts an opened site first once', () => {
  expect(parseSites(null)).toEqual([]);
  expect(parseSites('{bad')).toEqual([]);
  const recent = parseSites(JSON.stringify([{ name: 'A', lat: 1, lon: 2, wind: 3 }, { name: 'B', lat: 3, lon: 4 }]));
  expect(recent).toEqual([{ name: 'A', lat: 1, lon: 2 }, { name: 'B', lat: 3, lon: 4 }]);
  expect(withSite(recent, { name: 'B', lat: 3.000001, lon: 4, wind: 1 })).toEqual([{ name: 'B', lat: 3.000001, lon: 4 }, { name: 'A', lat: 1, lon: 2 }]);
});

it.each(['enc', routeRecord('enc', true)])('keeps the route offline, migrating 1 to the stored line (%s)', value => {
  const store = new Map([['av.route.offline', '1'], ['av.route.v1', value]]);
  const read = (key: string) => store.get(key) ?? null, write = (key: string, value: string | null) => { if (value === null) store.delete(key); else store.set(key, value); };
  expect(keptRoute(read, write)).toBe('enc');
  expect(store.get('av.route.offline')).toBe('enc');
  store.set('av.route.v1', 'other');
  expect(keptRoute(read, write)).toBe('enc');
});
