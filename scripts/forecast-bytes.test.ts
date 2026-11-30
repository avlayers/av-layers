import { expect, it } from 'vitest';
import { classify, overBudget, parseLimits, viewUrl } from './forecast-bytes';

const run = 'https://api.example/v1/models/gfs/runs/b1';

it('classifies forecast traffic by kind', () => {
  expect(classify(`${run}/data/f005/wind/3`)).toBe('wind');
  expect(classify(`${run}/data/f005/fine/3-7`)).toBe('fine');
  expect(classify(`${run}/data/f005/overview-16/24-29`)).toBe('overview');
  expect(classify(`${run}/data/f005/lift-4/0`)).toBe('lift');
  expect(classify(`${run}/data/f005/field-precip-rate/3-5`)).toBe('field-precip-rate');
  expect(classify(`${run}/data/f005/field-thermal-velocity/0`)).toBe('field-thermal-velocity');
  expect(classify(`${run}/data/f005`)).toBe('frame-descriptor');
  expect(classify(`${run}/samples?points=1,2`)).toBe('samples');
  expect(classify(`${run}/sample?lat=1&lon=2`)).toBe('samples');
  expect(classify(`${run}/grid?bbox=0,0,1,1`)).toBe('grid');
  expect(classify('https://api.example/tiles/gfs/b1/usable-lift-agl/f005/2/1/1.webp')).toBe('raster');
  expect(classify('https://api.example/v1/models')).toBe('metadata');
});

it('ignores everything else', () => {
  expect(classify('https://tiles.example/basemap/2/1/1.pbf')).toBeNull();
  expect(classify('https://preview.example/assets/index-abc.js')).toBeNull();
  expect(classify('not a url')).toBeNull();
});

it('reports each phase over its wire or request limit', () => {
  const rows = [{ phase: 'first-paint' as const, kind: 'overview', requests: 2, cached: 0, decodedBytes: 900, wireBytes: 300 }, { phase: 'first-paint' as const, kind: 'fine', requests: 1, cached: 0, decodedBytes: 500, wireBytes: 250 }, { phase: 'pan' as const, kind: 'fine', requests: 1, cached: 0, decodedBytes: 9, wireBytes: 9 }];
  expect(overBudget(rows, { 'first-paint': 550, pan: 9 })).toEqual([]);
  expect(overBudget(rows, { 'first-paint': 549, step: 0 })).toEqual(['first-paint: 550 B on the wire, limit 549 B']);
  expect(overBudget(rows, {}, { 'first-paint': 2, settled: 0 })).toEqual(['first-paint: 3 requests, limit 2']);
});

it('parses byte and request limits per phase', () => {
  expect(parseLimits(['--url', 'x', '--max', 'settled=3000000', '--max', 'step=0'])).toEqual({ settled: 3000000, step: 0 });
  expect(parseLimits(['--max-requests', 'settled=250', '--max', 'pan=1'], '--max-requests')).toEqual({ settled: 250 });
  expect(() => parseLimits(['--max', 'load=1'])).toThrow('Invalid --max load=1');
  expect(() => parseLimits(['--max', 'settled=1.5'])).toThrow('Invalid --max');
});

it('opens each view preset at full render quality', () => {
  expect(viewUrl('https://preview.example/', 'default')).toBe('https://preview.example/?renderQuality=full');
  expect(viewUrl('https://preview.example/?theme=slate', 'gfs-alps')).toBe('https://preview.example/?theme=slate&model=gfs&lat=46.5&lon=10&z=6&renderQuality=full');
});
