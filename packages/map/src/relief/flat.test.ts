import { expect, it } from 'vitest';
import { area, arrow, line, type Corners } from './flat.ts';
import type { Vec3 } from './gl.ts';

/** Greatest distance of a corner from the start in each direction. */
function extent(corners: Corners) {
  const values = (axis: number): readonly number[] => corners.filter((_, i) => i % 7 === axis);
  const [xs, zs] = [values(0), values(2)];
  return { east: Math.max(...xs), west: -Math.min(...xs), south: Math.max(...zs), north: -Math.min(...zs) };
}
it.each([
  ['east', 'west', [5, 0]],
  ['north', 'south', [0, 5]],
  ['west', 'east', [-5, 0]]
] as const)('an arrow with the wind to the %s has its tip there and starts at the place', (to, back, wind) => {
  const out: Corners = [];
  const camera = { axes: { x: [1, 0, 0], y: [0, 0, -1], z: [0, 1, 0] }, eye: [0, 10, 0], zoom: 1 } as const;
  arrow(out, [0, 1, 0], wind, 2, { color: [0, 0, 1], halo: [1, 1, 1] }, camera);
  const size = extent(out);
  expect(size[to]).toBeCloseTo(2, 1);
  expect(size[back]).toBeLessThan(0.1);
});
it('a line has the same width on the screen in front of the subject, and is thinner behind it', () => {
  /* the camera is 10 km above the ground and looks at a place 4 km below it */
  const camera = { axes: { x: [1, 0, 0], y: [0, 0, -1], z: [0, 1, 0] }, eye: [0, 10, 0], zoom: 4 } as const;
  const angleOf = (height: number): number => {
    const out: Corners = [];
    line(out, [0, height, 0], [0, height, 5], { color: [0, 0, 0], opacity: 1, width: 0.1 }, camera);
    return extent(out).east / (10 - height);
  };
  expect([9, 8, 6].map(angleOf)).toEqual([0.1, 0.1, 0.1].map(value => expect.closeTo(value, 6)));
  expect(angleOf(2)).toBeCloseTo(0.05, 6);
});
it('fills an area without its hole', () => {
  const square = (half: number): readonly Vec3[] => [
    [-half, 2, -half],
    [half, 2, -half],
    [half, 2, half],
    [-half, 2, half]
  ];
  const out: Corners = [];
  area(out, [square(3), square(1)], { color: [0, 0, 1], opacity: 0.5 });
  const corners = Array.from({ length: out.length / 7 }, (_, i) => out.slice(i * 7, i * 7 + 7));
  expect(new Set(corners.map(([, up, , ...ink]) => [up, ...ink].join()))).toEqual(new Set(['2,0,0,1,0.5']));
  const sizes = Array.from({ length: corners.length / 3 }, (_, i) => {
    const [[ax, , az], [bx, , bz], [cx, , cz]] = corners.slice(i * 3, i * 3 + 3) as [number[], number[], number[]];
    return Math.abs((bx! - ax!) * (cz! - az!) - (bz! - az!) * (cx! - ax!)) / 2;
  });
  expect(sizes.reduce((sum, size) => sum + size, 0)).toBeCloseTo(36 - 4);
});
