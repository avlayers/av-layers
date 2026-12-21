import { expect, it } from 'vitest';
import type { Map } from 'maplibre-gl';
import { cameraBounds } from './viewport-policy';

const mapWith = (west: number, south: number, east: number, north: number) => ({
  getBounds: () => ({ getWest: () => west, getSouth: () => south, getEast: () => east, getNorth: () => north })
}) as unknown as Map;

it('keeps dateline crossings and caps wide views at one world', () => {
  expect(cameraBounds(mapWith(170, -10, -170, 10))).toEqual([170, -10, -170, 10]);
  expect(cameraBounds(mapWith(-300, -10, 300, 10))).toEqual([-180, -10, 180, 10]);
});
