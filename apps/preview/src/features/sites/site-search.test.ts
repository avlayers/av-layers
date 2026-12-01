import { describe, expect, it } from 'vitest';
import { fold, formatAway, formatPlace, nearestSites, parsePoint, searchSites, siteHit, windSectors } from './site-search';

const HERE = { lat: 45.84, lon: 6.25 };
const SITES = [
  { name: 'Montmin (Col de la Forclaz)', lat: 45.8142, lon: 6.247, region: 'Haute-Savoie', country: 'FR', altitude: 1240 },
  { name: 'Col de la Forclaz', lat: 46.058, lon: 7.0, region: 'Wallis', regionEnglish: 'Valais', country: 'CH' },
  { name: 'Saint-Hilaire du Touvet', lat: 45.307, lon: 5.888, region: 'Isère', country: 'FR' },
  { name: 'Planfait', lat: 45.857, lon: 6.222, region: 'Haute-Savoie', country: 'FR' },
  { name: 'Décollage de Coche Cabane', lat: 45.81, lon: 6.34 },
  { name: 'Mt Gilbert', lat: -44.9, lon: 168.6, region: 'Otago', country: 'NZ' },
  { name: 'Mount Bakewell', lat: -31.9, lon: 116.7, region: 'Western Australia', country: 'AU' },
  { name: 'Stanwell Park', lat: -34.2, lon: 150.98, region: 'New South Wales', country: 'AU' },
  { name: 'Ολυμπος', english: 'Olympus', lat: 40.1, lon: 22.4, country: 'GR' }
];
const TOWNS = [{ name: 'Annecy', lat: 45.9, lon: 6.117 }, { name: 'Nelson', lat: 49.48, lon: -117.28 }, { name: 'Nelson', lat: -41.29, lon: 173.25 }];
const groups = (query: string, inView?: (site: { lon: number }) => boolean, near = HERE) =>
  searchSites(SITES, TOWNS, query, near, inView).map(group => [group.title, ...group.hits.map(hit => hit.name)]);
const names = (query: string, inView?: (site: { lon: number }) => boolean) => groups(query, inView).flatMap(group => group.slice(1));

describe('searchSites', () => {
  it('folds case, accents and punctuation', () => {
    expect(fold('  Saint-Hilaire (Décollage) ')).toBe('saint hilaire decollage');
    expect(fold('Sørli Łódź Straße')).toBe('sorli lodz strasse');
    expect(names('DECOLLAGE')).toEqual(['Décollage de Coche Cabane']);
    expect(names('saint hilaire')).toEqual(['Saint-Hilaire du Touvet']);
  });

  it('needs every word, in any order, and puts word starts before mid-word matches, then the nearest', () => {
    expect(names('forclaz col')).toEqual(['Montmin (Col de la Forclaz)', 'Col de la Forclaz']);
    expect(names('la')).toEqual(['Montmin (Col de la Forclaz)', 'Col de la Forclaz', 'Planfait', 'Décollage de Coche Cabane', 'Saint-Hilaire du Touvet']);
    expect(groups('ne')).toEqual([['By region or country', 'Stanwell Park', 'Mt Gilbert'], ['Within a name', 'Décollage de Coche Cabane']]);
    expect(names('forclaz zermatt')).toEqual([]);
    expect(searchSites(Array.from({ length: 20 }, (_, i) => ({ name: `Launch ${i}`, lat: 45, lon: 6 })), [], 'launch', HERE).flatMap(group => group.hits)).toHaveLength(8);
    expect(names('  ')).toEqual([]);
  });

  it('lists word-start matches in view first, and no mid-word match in view before a word-start match elsewhere', () => {
    expect(groups('col', site => site.lon > 6.5)).toEqual([['In this view', 'Col de la Forclaz'], ['Elsewhere, nearest first', 'Montmin (Col de la Forclaz)'], ['Within a name', 'Décollage de Coche Cabane']]);
    expect(groups('col', site => site.lon > 6.3 && site.lon < 6.5)).toEqual([['Elsewhere, nearest first', 'Montmin (Col de la Forclaz)', 'Col de la Forclaz'], ['Within a name', 'Décollage de Coche Cabane']]);
  });

  it('reads st and mt as their long forms, as whole words only', () => {
    expect(names('st hilaire')).toEqual(['Saint-Hilaire du Touvet']);
    expect(names('mount gilbert')).toEqual(['Mt Gilbert']);
    expect(names('mt bakewell')).toEqual(['Mount Bakewell']);
    expect(names('st')).toEqual(['Saint-Hilaire du Touvet', 'Stanwell Park']);
  });

  it('matches the English name, the region in either language and the country, after name matches', () => {
    expect(names('olympus')).toEqual(['Ολυμπος']);
    expect(groups('valais')).toEqual([['By region or country', 'Col de la Forclaz']]);
    expect(groups('forclaz wallis')).toEqual([['By region or country', 'Col de la Forclaz']]);
    expect(groups('australia')).toEqual([['By region or country', 'Mount Bakewell', 'Stanwell Park']]);
    expect(groups('haute')).toEqual([['By region or country', 'Planfait', 'Montmin (Col de la Forclaz)']]);
  });

  it('lists the launches around a town, measured from it, after launches named like it', () => {
    const found = searchSites(SITES, TOWNS, 'annecy', { lat: -40, lon: 170 });
    expect(found.map(group => group.title)).toEqual(['Near Annecy, France']);
    expect(found[0]!.hits.map(hit => hit.name)).toEqual(['Planfait', 'Montmin (Col de la Forclaz)', 'Décollage de Coche Cabane']);
    expect(found[0]!.hits[0]!.distanceM).toBeLessThan(10_000);
    expect(groups('an').map(group => group[0])).toEqual(['Within a name']);
    expect(groups('nelson')).toEqual([]);
  });

  it('offers names one letter off a long word only when nothing matches as typed', () => {
    expect(groups('forclas')).toEqual([['Similar names', 'Montmin (Col de la Forclaz)', 'Col de la Forclaz']]);
    expect(groups('planfiat')).toEqual([]);
    expect(groups('plamfait')).toEqual([['Similar names', 'Planfait']]);
    expect(groups('stanwel prk')).toEqual([]);
    expect(groups('forcl')).toEqual([['Elsewhere, nearest first', 'Montmin (Col de la Forclaz)', 'Col de la Forclaz']]);
    expect(groups('colx')).toEqual([]);
  });

  it('turns a coordinate pair into that point alone', () => {
    expect(searchSites(SITES, TOWNS, '46.5, 7.9', HERE)).toMatchObject([{ title: 'Coordinates', hits: [{ name: '', lat: 46.5, lon: 7.9 }] }]);
    expect(parsePoint('-33.9 151.2')).toEqual({ lat: -33.9, lon: 151.2 });
    expect(parsePoint('91, 7')).toBeNull();
    expect(parsePoint('col 7')).toBeNull();
  });
});

it('lists the nearest launches within the range', () => {
  expect(nearestSites(SITES, HERE, 2).map(hit => hit.name)).toEqual(['Planfait', 'Montmin (Col de la Forclaz)']);
  expect(nearestSites(SITES, HERE, 9, 10_000)).toHaveLength(3);
  expect(nearestSites([{ name: 'Over the dateline', lat: -16, lon: 179.99 }], { lat: -16, lon: -179.99 }, 1)).toHaveLength(1);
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

it('describes where a launch is and which winds it takes', () => {
  expect(formatPlace(SITES[0]!, 'metric')).toBe('Haute-Savoie, France · 1,240 m');
  expect(formatPlace(SITES[4]!, 'metric')).toBe('');
  expect(windSectors(2 | 1 << 2 | 2 << 14, 2)).toBe('N, NW');
  expect(windSectors(2 | 1 << 2 | 2 << 14, 1)).toBe('NE');
});
