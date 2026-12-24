import { WORLD, xy } from '@av/pilot';
import { describe, expect, it } from 'vitest';
import type { Box } from '../feed.ts';
import { viewOf } from './view.ts';

const [x, y] = xy(47, 11);
const phone = (dx = 0, dy = 0): Box => [x - 210 + dx, y - 440 + dy, x + 210 + dx, y + 440 + dy];
describe('views in steps', () => {
  it('cover more than the screen', () => {
    const { box } = viewOf(phone());
    expect(box[0] <= x - 210 && box[1] <= y - 440 && box[2] >= x + 210 && box[3] >= y + 440).toBe(true);
  });
  it('stay the same while a finger moves a little', () => {
    expect(new Set(Array.from({ length: 40 }, (_, i) => viewOf(phone(i, i / 2)).key)).size).toBeLessThanOrEqual(3);
  });
  it('name their borders in degrees', () => {
    const {
      bounds: [west, south, east, north]
    } = viewOf(phone());
    expect(west < 11 && east > 11 && south < 47 && north > 47).toBe(true);
  });
  it('go over the date line', () => {
    const [fx, fy] = xy(-17, 179.8);
    const {
      bounds: [west, , east]
    } = viewOf([fx - 300, fy - 300, fx + 300, fy + 300]);
    expect(west).toBeGreaterThan(178);
    expect(east).toBeLessThan(-178);
  });
  it('show the whole world at most once', () => {
    const { bounds } = viewOf([-WORLD, -100, WORLD * 2, WORLD + 100]);
    expect([bounds[0], bounds[2]]).toEqual([-180, 180]);
    expect(bounds[3]).toBeLessThan(86);
  });
});
