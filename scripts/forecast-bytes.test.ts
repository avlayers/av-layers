import { expect, it } from 'vitest';
import { classify, overBudget, parseLimits } from './forecast-bytes';

const run = 'https://api.example/v1/models/gfs/runs/b1';

it('classifies forecast traffic by kind', () => {
  expect(classify(`${run}/data/f005/wind/3`)).toBe('wind');
  expect(classify(`${run}/data/f005/fine/3-7`)).toBe('fine');
  expect(classify(`${run}/data/f005/overview-16/24-29`)).toBe('overview');
  expect(classify(`${run}/data/f005/lift-4/0`)).toBe('lift');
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

it('reports each phase over its wire limit', () => {
  const rows = [{ phase: 'load' as const, kind: 'overview', requests: 2, decodedBytes: 900, wireBytes: 300 }, { phase: 'load' as const, kind: 'fine', requests: 1, decodedBytes: 500, wireBytes: 250 }, { phase: 'pan' as const, kind: 'fine', requests: 1, decodedBytes: 9, wireBytes: 9 }];
  expect(overBudget(rows, { load: 550, pan: 9 })).toEqual([]);
  expect(overBudget(rows, { load: 549, step: 0 })).toEqual(['load: 550 B on the wire, limit 549 B']);
  expect(parseLimits(['--url', 'x', '--max', 'load=1500000', '--max', 'step=0'])).toEqual({ load: 1500000, step: 0 });
  expect(() => parseLimits(['--max', 'zoom=1'])).toThrow('Invalid --max zoom=1');
  expect(() => parseLimits(['--max', 'load=1.5'])).toThrow('Invalid --max');
});
