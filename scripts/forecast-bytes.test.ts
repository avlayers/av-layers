import { expect, it } from 'vitest';
import { classify } from './forecast-bytes';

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
