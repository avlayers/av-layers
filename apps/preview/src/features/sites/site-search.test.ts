import { describe, expect, it } from 'vitest';
import { findSites, fold, formatAway, nearestSites, parsePoint, siteHit } from './site-search';

const HERE = { lat: 45.84, lon: 6.25 };
const SITES = [
  { name: 'Montmin (Col de la Forclaz)', lat: 45.8142, lon: 6.247, country: 'FR' },
  { name: 'Col de la Forclaz', lat: 46.058, lon: 7.0 },
  { name: 'Saint-Hilaire du Touvet', lat: 45.307, lon: 5.888 },
  { name: 'Planfait', lat: 45.857, lon: 6.222 },
  { name: 'Décollage de Coche Cabane', lat: 45.81, lon: 6.34 }
];
const names = (query: string, inView?: (site: { lon: number }) => boolean) => findSites(SITES, query, HERE, inView).map(hit => hit.name);

describe('findSites', () => {
  it('folds case, accents and punctuation', () => {
    expect(fold('  Saint-Hilaire (Décollage) ')).toBe('saint hilaire decollage');
    expect(fold('Sørli Łódź Straße')).toBe('sorli lodz strasse');
    expect(names('DECOLLAGE')).toEqual(['Décollage de Coche Cabane']);
    expect(names('saint hilaire')).toEqual(['Saint-Hilaire du Touvet']);
  });

  it('needs every word, in any order, and puts word starts before other places, then the nearest', () => {
    expect(names('forclaz col')).toEqual(['Montmin (Col de la Forclaz)', 'Col de la Forclaz']);
    expect(names('la')).toEqual(['Montmin (Col de la Forclaz)', 'Col de la Forclaz', 'Planfait', 'Décollage de Coche Cabane', 'Saint-Hilaire du Touvet']);
    expect(names('forclaz annecy')).toEqual([]);
    expect(names('la', site => site.lon < 6).slice(0, 3)).toEqual(['Saint-Hilaire du Touvet', 'Montmin (Col de la Forclaz)', 'Col de la Forclaz']);
    expect(findSites(Array.from({ length: 20 }, (_, i) => ({ name: `Launch ${i}`, lat: 45, lon: 6 })), 'launch', HERE)).toHaveLength(8);
    expect(names('  ')).toEqual([]);
  });

  it('turns a coordinate pair into that point alone', () => {
    expect(findSites(SITES, '46.5, 7.9', HERE)).toMatchObject([{ name: '', lat: 46.5, lon: 7.9 }]);
    expect(parsePoint('-33.9 151.2')).toEqual({ lat: -33.9, lon: 151.2 });
    expect(parsePoint('91, 7')).toBeNull();
    expect(parsePoint('col 7')).toBeNull();
  });
});

it('lists the nearest launches within the range', () => {
  expect(nearestSites(SITES, HERE, 2).map(hit => hit.name)).toEqual(['Planfait', 'Montmin (Col de la Forclaz)']);
  expect(nearestSites(SITES, HERE, 9, 10_000)).toHaveLength(3);
});

it('measures distance and compass direction from the map centre', () => {
  const south = siteHit(SITES[0]!, HERE);
  expect(south.distanceM).toBeGreaterThan(2_800);
  expect(south.distanceM).toBeLessThan(2_950);
  expect(formatAway(south, 'metric')).toBe('2.9 km S');
  expect(formatAway(south, 'imperial')).toBe('1.8 mi S');
  expect(formatAway(siteHit({ name: '', lat: 45.84, lon: 8.25 }, HERE), 'metric')).toBe('155 km E');
  expect(formatAway(siteHit({ name: '', ...HERE }, HERE), 'metric')).toBe('here');
});
