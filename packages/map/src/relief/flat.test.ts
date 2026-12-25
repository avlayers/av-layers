import { expect, it } from 'vitest';
import { arrow, type Corners } from './flat.ts';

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
  const camera = { axes: { x: [1, 0, 0], y: [0, 0, -1], z: [0, 1, 0] }, zoom: 1 } as const;
  arrow(out, [0, 1, 0], wind, 2, { color: [0, 0, 1], halo: [1, 1, 1] }, camera);
  const size = extent(out);
  expect(size[to]).toBeCloseTo(2, 1);
  expect(size[back]).toBeLessThan(0.1);
});
