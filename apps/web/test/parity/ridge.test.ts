/** Ridge lift is the same in both apps, on the test tile of the batch job. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { STABLE_NONE, STABLE_STRONG } from '@av/contracts/wind-data';
import { kmh } from '@av/pilot';
import { towards } from '@av/air/math';
import { climbAt } from '../../../../packages/feed/src/live/maps/ridge/index.ts';
import { RELEASE, slopesOf } from '../../../../packages/feed/src/live/maps/ridge/slopes.ts';
import { readTile, SIDE, WIDE } from '../../../../packages/feed/src/live/maps/ridge/tile.ts';
import { RIDGE_BUILD } from '../../../preview/src/features/ridge/ridge-release';
import { renderRidgeTile } from '../../../preview/src/features/ridge/ridge-render';
import { CLIMB_COLOURS, LATTICE, RidgeState } from '../../../preview/src/features/ridge/ridge-rules';
import { decodeRidgeTile } from '../../../preview/src/features/ridge/ridge-tile';

type Wind = readonly [east: number, north: number];
const files = new URL('../../../batch/src/ridge/', import.meta.url);
const { x, y } = JSON.parse(readFileSync(new URL('golden.json', files), 'utf8')) as { x: number; y: number };
const bytes = new Uint8Array(readFileSync(new URL('golden.ridge', files)));
/* the same tile everywhere, so the wind comes over hills */
const [v1, v2] = [await decodeRidgeTile(bytes, { x, y }), await readTile(bytes, x, y)];
const slopes = slopesOf(() => v2);

const RAMP = new Uint8Array(1024).fill(255);
/** The greatest climb rate on the scale of v1, m/s. */
const TOP = 5;
/** The state and the climb rate of every pixel in v1, in uniform wind. */
function drawnByV1([u, v]: Wind, stable: number, gust = 5) {
  const everywhere = (value: number) => new Float32Array(LATTICE ** 2).fill(value);
  const wind = {
    u: everywhere(u),
    v: everywhere(v),
    gust: everywhere(gust),
    stable: new Uint8Array(LATTICE ** 2).fill(stable),
    night: new Uint8Array(LATTICE ** 2)
  };
  const states = new Uint8Array(SIDE ** 2);
  const pixels = renderRidgeTile(10, x, y, () => v1, wind, RAMP, TOP, states);
  return (i: number) => ({ state: states[i], climb: (pixels[i]! / CLIMB_COLOURS) * TOP });
}
const inV2 = (i: number, wind: Wind, stability: number, gust = 5): number | null | undefined => {
  const [column, row] = [i % SIDE, Math.floor(i / SIDE)];
  const at = [(x + (column + 0.5) / SIDE) * WIDE, (y + (row + 0.5) / SIDE) * WIDE] as const;
  return climbAt(slopes, ...at, { wind, gust, stability });
};
const PIXELS = Array.from({ length: 6000 }, (_, i) => (i * 43) % SIDE ** 2);
const DIRECTIONS = [0, 45, 80, 100, 135, 170, 180, 225, 250, 270, 290, 315];

it('reads the same files', () => {
  expect(RELEASE).toBe(RIDGE_BUILD);
});
it.each([4, 6, 8])('has the same lift, and none where v1 has a lee, at %s m/s', speed => {
  const count = { climb: 0, lee: 0 };
  const wrong: string[] = [];
  for (const degrees of DIRECTIONS) {
    const wind = towards(degrees, speed);
    const pixel = drawnByV1(wind, STABLE_NONE);
    for (const i of PIXELS) {
      const { state, climb } = pixel(i);
      const own = inV2(i, wind, STABLE_NONE);
      const isSame = state === RidgeState.Climb ? Math.abs((own ?? 0) - climb) < TOP / 200 : !own;
      if (!isSame) wrong.push(`pixel ${i} in a wind to ${degrees}°: ${own} instead of ${climb}, state ${state}`);
      if (state === RidgeState.Climb) count.climb++;
      if (state === RidgeState.Lee) count.lee++;
    }
  }
  expect(wrong).toEqual([]);
  expect(count.climb).toBeGreaterThan(100);
  if (speed > 5) expect(count.lee).toBeGreaterThan(100);
});
it('stops lift on the same slopes at 36 km/h of wind or 44 km/h of gusts', () => {
  const wind: Wind = [kmh(35.99), 0];
  const gust = kmh(43.99);
  const below = drawnByV1(wind, STABLE_NONE, gust);
  const lifting = PIXELS.filter(i => below(i).state === RidgeState.Climb);
  expect(lifting.length).toBeGreaterThan(100);
  expect(lifting.filter(i => !inV2(i, wind, STABLE_NONE, gust))).toEqual([]);
  for (const [speed, peak] of [
    [36, 43.99],
    [35.99, 44]
  ] as const) {
    const atLimit: Wind = [kmh(speed), 0];
    const pixel = drawnByV1(atLimit, STABLE_NONE, kmh(peak));
    expect(
      lifting.filter(i => pixel(i).state !== RidgeState.TooStrong || inV2(i, atLimit, STABLE_NONE, kmh(peak)) !== 0)
    ).toEqual([]);
  }
});
it('has no lift where v1 has none because of stable air', () => {
  const wind = towards(90, 4);
  const pixel = drawnByV1(wind, STABLE_STRONG);
  const stable = PIXELS.filter(i => pixel(i).state === RidgeState.Stable);
  expect(stable.length).toBeGreaterThan(100);
  expect(stable.filter(i => inV2(i, wind, STABLE_STRONG))).toEqual([]);
});
