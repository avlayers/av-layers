import { describe, expect, it } from 'vitest';
import { windMarkPlacement } from './route-editor';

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
