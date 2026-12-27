/** The range of a glide is the same in v1 and v2. v2 flies straight where v1 flies from cell to cell, so it arrives slightly higher. */
import { expect, it } from 'vitest';
import { DEFAULT_WING, reach, type Ground } from '@av/pilot';
import { solveGlide } from '../../../preview/src/features/glide/glide-model';

const SIZE = 121;
const CELL_M = 100;
const MIDDLE = SIZE >> 1;
/** The ground around the start, by metres to the east and to the north. */
function groundOf(height: (east: number, north: number) => number): Ground {
  const z = Float32Array.from({ length: SIZE ** 2 }, (_, k) =>
    height(((k % SIZE) - MIDDLE) * CELL_M, (MIDDLE - Math.floor(k / SIZE)) * CELL_M)
  );
  return { n: SIZE, cell: CELL_M, z };
}
const LANDS = {
  hills: groundOf((east, north) => 900 + 250 * Math.cos(east / 300) * Math.cos(north / 300)),
  valley: groundOf(east => 600 + Math.min(1200, Math.abs(east + 1500) * 0.4)),
  slope: groundOf((_east, north) => 1200 + north * 0.2)
};

it.each([
  ['hills', [0, 0]],
  ['hills', [0, -6]],
  ['valley', [5, 0]],
  ['valley', [4, 4]],
  ['slope', [-5, 2]]
] as const)('over %s in a wind of %j', (name, [east, north]) => {
  const ground = LANDS[name];
  const over = 400;
  const alt = ground.z[MIDDLE * SIZE + MIDDLE]! + over;
  const own = reach(ground, { alt, wing: DEFAULT_WING, wind: () => [east, north], goalHeight: 0 });
  const glide = {
    extraM: over,
    ratio: DEFAULT_WING.ratio,
    speedKmh: DEFAULT_WING.speed * 3.6,
    eastMs: east,
    northMs: north
  };
  const { arrival } = solveGlide({ ground: ground.z, size: SIZE, stepM: CELL_M, ...glide });
  const seen = { both: 0, own: 0, old: 0 };
  const higher: number[] = [];
  arrival.forEach((before, k) => {
    const now = own.height[k]! - ground.z[k]!;
    if (now >= 0 && before >= 0) {
      seen.both++;
      higher.push(now - before);
    } else if (now >= 0) seen.own++;
    else if (before >= 0) seen.old++;
  });
  expect(seen.both).toBeGreaterThan(1500);
  expect([seen.own / seen.both < 0.02, seen.old / seen.both < 0.08]).toEqual([true, true]);
  higher.sort((a, b) => a - b);
  expect(higher[0]).toBeGreaterThan(-5);
  expect(higher[Math.floor(higher.length / 2)]).toBeLessThan(30);
  expect(higher.at(-1)).toBeLessThan(110);
});
