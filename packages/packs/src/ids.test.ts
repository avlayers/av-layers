import { expect, it } from 'vitest';
import { withinGeographicBounds } from '@av/contracts/geometry';
import { packAssets } from './assets';
import { coverage, covers, uncovered } from './cover';
import { routePackBounds } from './ids';

it('returns padded bounds for a normal route', () => {
  const bounds = routePackBounds([{ lat: 46, lon: 7 }, { lat: 46.5, lon: 7.5 }]);
  expect(bounds).not.toBeNull();
  const [west, south, east, north] = bounds!;
  expect(west).toBeLessThan(7);
  expect(east).toBeGreaterThan(7.5);
  expect(south).toBeCloseTo(45.9, 6);
  expect(north).toBeCloseTo(46.6, 6);
});

it('supports antimeridian-crossing routes with west > east bounds', () => {
  const route = [{ lat: 10, lon: 179.6 }, { lat: 10.4, lon: -179.6 }];
  const bounds = routePackBounds(route);
  expect(bounds).not.toBeNull();
  const [west, south, east, north] = bounds!;
  expect(west).toBeGreaterThan(east);
  expect(west).toBeGreaterThan(179);
  expect(west).toBeLessThan(179.6);
  expect(east).toBeLessThan(-179);
  expect(east).toBeGreaterThan(-179.6);
  expect(south).toBeCloseTo(9.9, 6);
  expect(north).toBeCloseTo(10.5, 6);
  for (const point of route) expect(withinGeographicBounds(point.lat, point.lon, bounds!)).toBe(true);

  // Guardrails: packAssets and cover geometry stay consistent for west > east bounds.
  const assets = packAssets(bounds!, 'https://tiles.test/v1/{z}/{x}/{y}.pbf', { origin: 'https://app.test', airspaceTag: '' });
  const z8 = assets.filter(asset => asset.url.includes('/v1/8/'));
  expect(z8.some(asset => asset.url.includes('/v1/8/255/'))).toBe(true);
  expect(z8.some(asset => asset.url.includes('/v1/8/0/'))).toBe(true);
  expect(coverage([bounds!])).toEqual([[west, south, east + 360, north]]);
  expect(covers([bounds!], [179.6, 10, -179.6, 10.4])).toBe(true);
  const gap = uncovered([bounds!]);
  expect(gap.some(([w, s, e, n]) => w >= west && e <= 180 && s >= south && n <= north)).toBe(false);
  expect(gap.some(([w, s, e, n]) => w >= -180 && e <= east && s >= south && n <= north)).toBe(false);
});

it('wraps a single point whose margin crosses the antimeridian', () => {
  const bounds = routePackBounds([{ lat: 10, lon: 179.95 }]);
  expect(bounds).not.toBeNull();
  const [west, , east] = bounds!;
  expect(west).toBeGreaterThan(east);
  expect(withinGeographicBounds(10, 179.95, bounds!)).toBe(true);
});

it('rejects genuinely >250 km wrapped spans while respecting cosine latitude scaling', () => {
  // 3 deg wrapped span at 10 N (~330 km) exceeds ROUTE_MAX = 2.25 deg.
  expect(routePackBounds([{ lat: 10, lon: 178.5 }, { lat: 10, lon: -178.5 }])).toBeNull();
  // 2.2 deg + 0.2 deg margins = 2.4 deg at equator (> 2.25 deg).
  expect(routePackBounds([{ lat: 0, lon: 178.9 }, { lat: 0, lon: -178.9 }])).toBeNull();
  // 4.0 deg + 0.4 deg margins at 60 N: 4.4 * cos(60 deg) = 2.2 <= 2.25 (accepted).
  const highLat = routePackBounds([{ lat: 60, lon: 178.0 }, { lat: 60, lon: -178.0 }]);
  expect(highLat).not.toBeNull();
  expect(highLat![0]).toBeGreaterThan(highLat![2]);
  // 5.0 deg + 0.4 deg margins at 60 N: 5.4 * cos(60 deg) = 2.7 > 2.25 (rejected).
  expect(routePackBounds([{ lat: 60, lon: 177.5 }, { lat: 60, lon: -177.5 }])).toBeNull();
});

it('rejects empty, polar, non-finite, and globe-spanning routes', () => {
  expect(routePackBounds([])).toBeNull();
  expect(routePackBounds([{ lat: 85, lon: 0 }])).toBeNull();
  expect(routePackBounds([{ lat: -85, lon: 0 }])).toBeNull();
  expect(routePackBounds([{ lat: 10, lon: Number.NaN }])).toBeNull();
  expect(routePackBounds([{ lat: 0, lon: 0 }, { lat: 0, lon: 120 }, { lat: 0, lon: -120 }])).toBeNull();
});
