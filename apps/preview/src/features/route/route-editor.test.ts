import { describe, expect, it } from 'vitest';
import { lonNear, mercY } from '../map/mercator';
import { RouteEditor, windMarkPlacement } from './route-editor';

describe('windMarkPlacement', () => {
  it('puts the mark below an eastbound leg and right of a northbound one', () => {
    const east = windMarkPlacement({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }, 0);
    expect(east.textOffset[0]).toBeCloseTo(0);
    expect(east.textOffset[1]).toBeGreaterThan(0);
    expect(east.textAnchor).toBe('top');
    const north = windMarkPlacement({ lat: 0, lon: 0 }, { lat: 1, lon: 0 }, 0);
    expect(north.textOffset[0]).toBeGreaterThan(0);
    expect(north.textAnchor).toBe('left');
  });
  it('gives the arrow its offset in its own rotated frame', () => {
    // Pointing east (90°), a screen-down offset is the arrow's own −x.
    const { iconOffset } = windMarkPlacement({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }, 90);
    expect(iconOffset[0]).toBeCloseTo(22);
    expect(iconOffset[1]).toBeCloseTo(0);
  });
});

it.each([
  [46, 7, 47, 8.5, 7, 0],
  [77, 20, 79, 22, 21, 0],
  [46, 7, 47, 8.5, 7, 0.3],
  [60, 179, 61, -179, -179, 0.2],
  [60, -179, 61, 179, 179, 0.2]
])('hits the rendered insert handle on %i,%i to %i,%f near %i at pitch %f', (lat, lon, lat2, lon2, center, pitch) => {
  const points = [{ lat, lon }, { lat: lat2, lon: lon2 }];
  const project = ([lng, phi]: number[]) => {
    const y = (mercY(phi!) - mercY(lat)) * 50;
    const scale = 1000 / (1 + pitch * y);
    return { x: (lng! - center) * scale, y: y * scale };
  };
  const map = { project, getCenter: () => ({ lng: center }) };
  const editor: RouteEditor = Object.assign(Object.create(RouteEditor.prototype), { options: { map }, points, units: 'metric', lastPointer: 'mouse' });
  const mid = editor['features']().features.find(feature => feature.properties?.kind === 'mid')!.geometry;
  if (mid.type !== 'Point') throw new Error('Missing handle');
  const [lng, phi] = mid.coordinates;
  const start = lonNear(lon, center);
  expect(lng).toBe((start + lonNear(lon2, start)) / 2);
  expect(mercY(phi!)).toBeCloseTo((mercY(lat) + mercY(lat2)) / 2, 12);
  const { x, y } = project(mid.coordinates);
  expect(editor['hitAt'](x, y, 0)).toEqual({ kind: 'mid', index: 0, lat: phi, lon: lng });
});
