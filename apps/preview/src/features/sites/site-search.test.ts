import { describe, expect, it } from 'vitest';
import { fold, formatAway, formatPlace, formatWind, nearestSites, parsePoint, searchSites, siteHit } from './site-search';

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
const TOWNS = [
  { name: 'Annecy', lat: 45.9, lon: 6.117, region: 'Haute-Savoie', country: 'FR' }, { name: 'Nelson', lat: 49.48, lon: -117.28, country: 'CA' },
  { name: 'Geneva', lat: 46.2, lon: 6.15, region: 'Genève', country: 'CH' },
  { name: 'Stanwell Town', lat: -34.2, lon: 150.98, country: 'AU' }
];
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
    expect(groups('ne')).toEqual([['By region', 'Stanwell Park', 'Mt Gilbert'], ['Other matches', 'Décollage de Coche Cabane']]);
    expect(names('forclaz zermatt')).toEqual([]);
    expect(searchSites(Array.from({ length: 20 }, (_, i) => ({ name: `Launch ${i}`, lat: 45, lon: 6 })), [], 'launch', HERE).flatMap(group => group.hits)).toHaveLength(8);
    expect(names('  ')).toEqual([]);
  });

  it('lists word-start matches in view first, and no mid-word match in view before a word-start match elsewhere', () => {
    expect(groups('col', site => site.lon > 6.5)).toEqual([['In this view', 'Col de la Forclaz'], ['Elsewhere', 'Montmin (Col de la Forclaz)'], ['Other matches', 'Décollage de Coche Cabane']]);
    expect(groups('col', site => site.lon > 6.3 && site.lon < 6.5)).toEqual([['Elsewhere', 'Montmin (Col de la Forclaz)', 'Col de la Forclaz'], ['Other matches', 'Décollage de Coche Cabane']]);
  });

  it('reads st and mt as their long forms, as whole words only', () => {
    expect(names('st hilaire')).toEqual(['Saint-Hilaire du Touvet']);
    expect(names('mount gilbert')).toEqual(['Mt Gilbert']);
    expect(names('mt bakewell')).toEqual(['Mount Bakewell']);
    expect(names('st')).toEqual(['Saint-Hilaire du Touvet', 'Stanwell Park']);
  });

  it('matches the English name, the region in either language and the country, after name matches', () => {
    expect(names('olympus')).toEqual(['Ολυμπος']);
    expect(groups('valais')).toEqual([['By region', 'Col de la Forclaz']]);
    expect(groups('forclaz wallis')).toEqual([['By region', 'Col de la Forclaz']]);
    expect(groups('australia')).toEqual([['By region', 'Mount Bakewell', 'Stanwell Park']]);
    expect(groups('haute')).toEqual([['By region', 'Planfait', 'Montmin (Col de la Forclaz)']]);
  });

  it('lists matching towns and the launches around them, after launches named like them', () => {
    const found = searchSites(SITES, TOWNS, 'annecy', { lat: -40, lon: 170 });
    expect(found.map(group => group.title)).toEqual(['Places', 'Near Annecy, France']);
    expect(found[0]!.hits).toMatchObject([{ name: 'Annecy', lat: 45.9, lon: 6.117, place: true }]);
    expect(found[1]!.hits.map(hit => hit.name)).toEqual(['Planfait', 'Montmin (Col de la Forclaz)', 'Décollage de Coche Cabane']);
    expect(found[1]!.hits[0]!.place).toBeUndefined();
    expect(found[1]!.hits[0]!.distanceM).toBeLessThan(10_000);
    expect(groups('an').map(group => group[0])).toEqual(['Other matches']);
    expect(groups('nelson')).toEqual([['Places', 'Nelson']]);
    expect(groups('ann')).toEqual([]);
    expect(groups('gene').map(group => group[0])).toEqual(['Places', 'Near Geneva, Switzerland']);
  });

  it('lists each launch once, tells same-named towns apart and holds the row count', () => {
    const sydneys = [{ name: 'Sydney', lat: -33.9, lon: 151.2, region: 'New South Wales', country: 'AU' }, { name: 'Sydney', lat: 46.1, lon: -60.2, region: 'Nova Scotia', country: 'CA' }, { name: 'Sydney', lat: -37.8, lon: 144.9, region: 'Victoria', country: 'AU' }];
    const launches = [...SITES, { name: 'Flinders', lat: -37.85, lon: 144.95 }];
    expect(searchSites(launches, sydneys, 'sydney', { lat: -35, lon: 149 }).map(group => [group.title, ...group.hits.map(hit => hit.name)]))
      .toEqual([['Places', 'Sydney', 'Sydney'], ['Near Sydney, New South Wales, Australia', 'Stanwell Park'], ['Near Sydney, Victoria, Australia', 'Flinders']]);
    expect(searchSites(launches, sydneys.slice(0, 2), 'sydney', HERE).map(group => group.title)).toEqual(['Places', 'Near Sydney, Australia']);
    expect(groups('stanwell')).toEqual([['Elsewhere', 'Stanwell Park'], ['Places', 'Stanwell Town']]);
    const many = [...Array.from({ length: 12 }, (_, i) => ({ name: `Annecy ${i}`, lat: 45.9 + i / 1000, lon: 6.117, country: 'FR' })), ...Array.from({ length: 12 }, (_, i) => ({ name: `Other ${i}`, lat: 45.95 + i / 1000, lon: 6.117, region: 'Annecy land', country: 'FR' }))];
    const found = searchSites(many, TOWNS, 'annecy', HERE);
    expect(found.map(group => [group.title, group.hits.length])).toEqual([['Elsewhere', 5], ['Places', 1], ['Near Annecy, France', 5]]);
    expect(new Set(found.flatMap(group => group.hits.map(hit => hit.name))).size).toBe(11);
    expect(searchSites(many, [], 'annecy', HERE).map(group => [group.title, group.hits.length])).toEqual([['Elsewhere', 8]]);
  });

  it('puts a whole-word match before a longer word that starts the same', () => {
    const sites = [{ name: 'Birtedalen', lat: 45.85, lon: 6.25 }, { name: 'Billing - Bir', lat: 32, lon: 76.7 }];
    expect(searchSites(sites, [], 'bir', HERE)[0]!.hits.map(hit => hit.name)).toEqual(['Billing - Bir', 'Birtedalen']);
  });

  it('offers names one letter off a long word only when nothing matches as typed', () => {
    expect(groups('forclas')).toEqual([['Similar names', 'Montmin (Col de la Forclaz)', 'Col de la Forclaz']]);
    expect(groups('planfiat')).toEqual([['Similar names', 'Planfait']]);
    expect(groups('plxnfxit')).toEqual([]);
    expect(groups('st hilaere')).toEqual([['Similar names', 'Saint-Hilaire du Touvet']]);
    expect(groups('plamfait')).toEqual([['Similar names', 'Planfait']]);
    expect(groups('stanwel prk')).toEqual([]);
    expect(groups('forcl')).toEqual([['Elsewhere', 'Montmin (Col de la Forclaz)', 'Col de la Forclaz']]);
    expect(groups('colx')).toEqual([]);
  });

  it('tolerates a single 1-edit token anomaly alongside exact sibling matches', () => {
    const potm = [
      { name: 'Point ot the Mountain -South side (PotM)', lat: 40.453, lon: -111.902, region: 'Utah', country: 'US' },
      { name: 'Point of the Mountain - North Side', lat: 40.461, lon: -111.901, region: 'Utah', country: 'US' }
    ];
    const found = searchSites(potm, [], 'Point of the Mountain', HERE);
    expect(found.flatMap(group => group.hits.map(hit => hit.name))).toEqual([
      'Point of the Mountain - North Side',
      'Point ot the Mountain -South side (PotM)'
    ]);
  });

  it('turns coordinate pairs, cardinals, DMS, geo URIs, and pasted map URLs into that point alone', () => {
    expect(searchSites(SITES, TOWNS, '46.5, 7.9', HERE)).toMatchObject([{ title: 'Coordinates', hits: [{ name: '', lat: 46.5, lon: 7.9 }] }]);
    expect(parsePoint('-33.9 151.2')).toEqual({ lat: -33.9, lon: 151.2 });
    expect(parsePoint('(40.457, -111.902)')).toEqual({ lat: 40.457, lon: -111.902 });
    expect(parsePoint('40.457N, 111.902W')).toEqual({ lat: 40.457, lon: -111.902 });
    expect(parsePoint('40.457° N, 111.902° W')).toEqual({ lat: 40.457, lon: -111.902 });
    expect(parsePoint('45.81º N, 6.25º E')).toEqual({ lat: 45.81, lon: 6.25 });
    expect(parsePoint('N 40.457, W 111.902')).toEqual({ lat: 40.457, lon: -111.902 });
    expect(parsePoint('N45.81 E6.25')).toEqual({ lat: 45.81, lon: 6.25 });
    const dms = parsePoint('46°57\'22.5"N 8°59\'06.2"E');
    expect(dms?.lat).toBeCloseTo(46 + 57 / 60 + 22.5 / 3600, 6);
    expect(dms?.lon).toBeCloseTo(8 + 59 / 60 + 6.2 / 3600, 6);
    const dmsCompact = parsePoint('45°53\'57"N 6°07\'46"E');
    expect(dmsCompact?.lat).toBeCloseTo(45 + 53 / 60 + 57 / 3600, 6);
    expect(dmsCompact?.lon).toBeCloseTo(6 + 7 / 60 + 46 / 3600, 6);
    const ddm = parsePoint('45° 53.95\' N, 6° 07.77\' E');
    expect(ddm?.lat).toBeCloseTo(45 + 53.95 / 60, 6);
    expect(ddm?.lon).toBeCloseTo(6 + 7.77 / 60, 6);
    const dmsSouthWest = parsePoint('33°54\'00"S, 151°12\'00"W');
    expect(dmsSouthWest).toEqual({ lat: -33.9, lon: -151.2 });
    // Google Maps (@lat,lon, !3d/!4d pin, query=%2C, q=)
    expect(parsePoint('@40.457,-111.902,14z')).toEqual({ lat: 40.457, lon: -111.902 });
    expect(parsePoint('https://www.google.com/maps/@40.457,-111.902,14z')).toEqual({ lat: 40.457, lon: -111.902 });
    expect(parsePoint('https://www.google.com/maps/place/Montmin/@45.8,6.2,14z/data=!3m1!4b1!4m6!3m5!1s0x0!8m2!3d45.8142!4d6.247')).toEqual({ lat: 45.8142, lon: 6.247 });
    expect(parsePoint('https://www.google.com/maps/search/?api=1&query=45.81420%2C6.24700')).toEqual({ lat: 45.8142, lon: 6.247 });
    expect(parsePoint('https://www.google.com/maps/search/?api=1&query=40.457%2C%20-111.902')).toEqual({ lat: 40.457, lon: -111.902 });
    expect(parsePoint('https://maps.google.com/?q=40.457,+-111.902')).toEqual({ lat: 40.457, lon: -111.902 });
    expect(parsePoint('https://maps.google.com/?q=45.8142,6.247')).toEqual({ lat: 45.8142, lon: 6.247 });
    // Apple Maps (ll=, coordinate=)
    expect(parsePoint('https://maps.apple.com/?ll=45.8142,6.2470')).toEqual({ lat: 45.8142, lon: 6.247 });
    expect(parsePoint('https://maps.apple.com/?q=Annecy&ll=45.9000,6.1170')).toEqual({ lat: 45.9, lon: 6.117 });
    expect(parsePoint('https://maps.apple.com/place?coordinate=45.8142%2C6.2470')).toEqual({ lat: 45.8142, lon: 6.247 });
    // OpenStreetMap (#map=zoom/lat/lon, mlat/mlon)
    expect(parsePoint('https://www.openstreetmap.org/#map=14/45.8142/6.2470')).toEqual({ lat: 45.8142, lon: 6.247 });
    expect(parsePoint('https://www.openstreetmap.org/?mlat=45.8142&mlon=6.2470#map=14/45.9000/6.1000')).toEqual({ lat: 45.8142, lon: 6.247 });
    // Windy (path and query)
    expect(parsePoint('https://www.windy.com/?gfs,wind,surface,45.814,6.247,12,d:picker')).toEqual({ lat: 45.814, lon: 6.247 });
    expect(parsePoint('https://www.windy.com/?45.814,6.247,12')).toEqual({ lat: 45.814, lon: 6.247 });
    expect(parsePoint('https://www.windy.com/45.814/6.247?45.814,6.247,12')).toEqual({ lat: 45.814, lon: 6.247 });
    expect(parsePoint('https://www.windy.com/45.814/6.247')).toEqual({ lat: 45.814, lon: 6.247 });
    // AV Layers gives site= precedence over the camera coordinates.
    expect(parsePoint('?lat=40.3&lon=44.7')).toEqual({ lat: 40.3, lon: 44.7 });
    expect(parsePoint('https://windmark.app/?lat=40.3&lng=44.7&z=11')).toEqual({ lat: 40.3, lon: 44.7 });
    expect(parsePoint('https://windmark.app/?lat=45.8&lon=6.2&z=11&site=45.85700,6.22200')).toEqual({ lat: 45.857, lon: 6.222 });
    // Geo URI (RFC 5870, with optional altitude and parameters)
    expect(parsePoint('geo:45.8142,6.2470?z=14')).toEqual({ lat: 45.8142, lon: 6.247 });
    expect(parsePoint('geo:45.8142,6.2470,1240;u=35')).toEqual({ lat: 45.8142, lon: 6.247 });
    expect(parsePoint('geo:45.8142,6.2470,1240?z=14')).toEqual({ lat: 45.8142, lon: 6.247 });
    expect(parsePoint('−33.4500, −70.6500')).toEqual({ lat: -33.45, lon: -70.65 });
    expect(parsePoint("−0°27' −70°39'")).toEqual({ lat: -0.45, lon: -70.65 });
    // Invalid / out-of-range
    expect(parsePoint('91, 7')).toBeNull();
    expect(parsePoint('-91, 7')).toBeNull();
    expect(parsePoint('45, 181')).toBeNull();
    expect(parsePoint('45, -181')).toBeNull();
    expect(parsePoint('@91,-111.902,14z')).toBeNull();
    expect(parsePoint('?lat=40.3&lon=181')).toBeNull();
    expect(parsePoint('https://www.openstreetmap.org/#map=14/91/6.2470')).toBeNull();
    expect(parsePoint('https://maps.apple.com/?ll=91,6.2470')).toBeNull();
    expect(parsePoint('46°60\'00"N 8°00\'00"E')).toBeNull();
    expect(parsePoint('40.457N, 111.902')).toBeNull();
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
  expect(formatWind(2 | 1 << 2 | 2 << 14)).toBe('Good wind N, NW · possible NE');
  expect(formatWind(2)).toBe('Good wind N');
  expect(formatWind(2 << 8, true)).toBe('Good wind S (from terrain)');
  expect(formatWind(1 << 8)).toBe('Possible wind S');
});
