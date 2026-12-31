import { describe, expect, it } from 'vitest';
import { groundCut } from './cut.ts';
import type { Fit } from '@av/air';
import type { Spot } from './facts.ts';
import { metresPerUnit, xy } from './geo.ts';
import { along, footOf, gridRelief, range, slope, type Relief } from './relief.ts';
import { facing, spotOn } from './spot.ts';

const at = xy(47, 11);
const m = metresPerUnit(at[1]);
/** A ridge from west to east: 1,000 m at the foot, 2,000 m at the top two kilometres to the north, and lower behind it. */
const ridge: Relief = {
  at: (_x, y) => {
    const north = (at[1] - y) * m;
    if (north < -2000) return 1000;
    return north < 2000 ? 1500 + north / 4 : Math.max(1200, 2000 - (north - 2000) / 3);
  }
};
const flat: Relief = { at: () => 500 };

describe('terrain', () => {
  it('interpolates between the points of a grid and is null outside', () => {
    const grid = gridRelief({ x0: 0, y0: 0, size: 2, cols: 2, rows: 2, z: [0, 10, 20, 30] });
    expect([grid.at(1, 1), grid.at(2, 1), grid.at(2, 2), grid.at(-3, 1)]).toEqual([
      0,
      expect.closeTo(5, 0),
      expect.closeTo(15, 0),
      null
    ]);
  });
  it('has a direction and a gradient of the slope', () => {
    const lie = slope(ridge, at)!;
    expect(lie.faces).toBeCloseTo(180, 0);
    expect(lie.grade).toBeCloseTo(0.25, 1);
  });
  it('finds the foot of a slope', () => {
    const foot = footOf(ridge, at, 180)!;
    expect(ridge.at(...foot.at)).toBeCloseTo(1000, -1);
    expect(foot.metres).toBeGreaterThan(1900);
  });
  it('ends at the edge of the known area', () => {
    const half: Relief = { at: (x, y) => (y > at[1] + 10 ? null : ridge.at(x, y)) };
    expect(range(half, at, 2000)).toBeNull();
    expect(along(half, at, 180, 0, 3000, 30).length).toBeLessThan(10);
  });
});
describe('a place on the terrain', () => {
  const place = { id: 'a', name: 'A', area: '', lat: 47, lon: 11, kind: 'launch' as const };
  it('faces down the slope if it has no listed directions', () => {
    const spot = spotOn(ridge, place)!;
    expect([spot.alt, spot.guessed, spot.flat]).toEqual([1500, true, false]);
    expect(spot.sectors).toEqual([0, 0, 0, 1, 2, 1, 0, 0]);
  });
  it('prefers listed directions to those of the terrain', () => {
    const spot = spotOn(ridge, { ...place, sectors: [0, 0, 0, 0, 0, 1, 2, 1] })!;
    expect(spot.guessed).toBe(false);
    expect(spot.faces).toBeCloseTo(270, 0);
  });
  it('needs no terrain if everything is listed, and is null without both', () => {
    const listed = { ...place, alt: 1640, sectors: [0, 0, 0, 0, 0, 1, 2, 1] as const };
    const bare = spotOn(null, listed)!;
    expect([bare.alt, bare.flat, bare.guessed]).toEqual([1640, false, false]);
    expect(bare).toEqual(spotOn(ridge, listed));
    expect([spotOn(null, place), spotOn(null, { ...place, alt: 1640 })]).toEqual([null, null]);
  });
  it('has all directions on flat ground', () => {
    const spot = spotOn(flat, { ...place, kind: 'pin' })!;
    expect([spot.flat, spot.faces, spot.sectors.every(fit => fit === 2)]).toEqual([true, null, true]);
  });
  it('is closed if its name says so', () => {
    const closed = (name: string) => spotOn(ridge, { ...place, name })!.closed;
    expect(
      [
        'Fort Funston (no PG)',
        'Stonehenge (Closed)',
        'Hang gliders only',
        'STENGT FOR ALL FLYVING',
        'Elfer',
        'Beynes (private)',
        'Closeburn'
      ].map(closed)
    ).toEqual([true, true, true, true, false, false, false]);
  });
  it('accepts any listed directions', () => {
    const listed = (...sectors: Fit[]) => spotOn(ridge, { ...place, sectors })!;
    expect(listed(0, 0, 1, 0, 0, 0, 0, 0)).toMatchObject({ guessed: false, faces: expect.closeTo(90) as number });
    expect(listed(2, 2, 2, 2, 2, 2, 2, 2)).toMatchObject({ guessed: false, faces: null, flat: false });
    /* an empty list would mean that no wind is suitable, so the terrain is used */
    expect(listed(0, 0, 0, 0, 0, 0, 0, 0)).toMatchObject({ guessed: true, faces: expect.closeTo(180) as number });
  });
  describe('on ground that rises to the north, with a step 500 m away', () => {
    const on = (grade: number, step: number, kind: Spot['kind'] = 'pin') => {
      const north = (y: number): number => (at[1] - y) * m;
      const ground: Relief = { at: (_x, y) => 500 + north(y) * grade + (north(y) > 500 ? step : 0) };
      return spotOn(ground, { ...place, kind })!;
    };
    it('is flat if its surroundings are flat as well', () => {
      expect([on(0.06, 0).flat, on(0.08, 0).flat]).toEqual([true, false]);
      expect([on(0, 120).flat, on(0, 140).flat, on(0, -140).flat]).toEqual([true, false, false]);
    });
    it('takes any wind on level ground, unless it is a launch', () => {
      const faces = [on(0.02, 300), on(0.08, 300), on(0.02, 300, 'launch')].map(spot => spot.faces);
      expect(faces).toEqual([null, expect.closeTo(180), expect.closeTo(180)]);
    });
  });
  it('is null while the terrain or its surroundings are unknown', () => {
    const near: Relief = { at: (x, y) => (Math.hypot(x - at[0], y - at[1]) * m < 350 ? 500 : null) };
    expect([spotOn({ at: () => null }, place), spotOn(near, place)]).toEqual([null, null]);
    expect(groundCut(near, spotOn(flat, place)!)).toBeNull();
  });
  it('has no direction if the listed ones cancel out', () => {
    expect(facing([2, 0, 0, 0, 2, 0, 0, 0])).toBeNull();
    expect(facing([0, 0, 1, 2, 1, 0, 0, 0])).toBeCloseTo(135, 5);
  });
  it('has a profile from the foot to behind the ridge, with the exact height of the launch', () => {
    const cut = groundCut(ridge, spotOn(ridge, place)!)!;
    expect(cut.front.at(-1)).toEqual([expect.closeTo(0), expect.closeTo(1500)]);
    expect(cut.back[0]).toEqual([expect.closeTo(0), expect.closeTo(1500)]);
    expect(Math.min(...cut.front.map(([, z]) => z))).toBeLessThan(1050);
    expect(Math.max(...cut.back.map(([, z]) => z))).toBeGreaterThan(1900);
  });
});
