/** Lift along the slopes reads the same on both maps, checked on the tile the batch keeps for its readers. */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { STABLE_NONE, STABLE_STRONG } from '@av/contracts/wind-data';
import { RELEASE } from '../../../../packages/feed/src/live/maps/ridge/faces.ts';
import { climbOn } from '../../../../packages/feed/src/live/maps/ridge/index.ts';
import { readTile } from '../../../../packages/feed/src/live/maps/ridge/tile.ts';
import { RIDGE_BUILD } from '../../../preview/src/features/ridge/ridge-release';
import { renderRidgeTile } from '../../../preview/src/features/ridge/ridge-render';
import { LATTICE, RidgeState } from '../../../preview/src/features/ridge/ridge-rules';
import { decodeRidgeTile } from '../../../preview/src/features/ridge/ridge-tile';

const files = new URL('../../../batch/src/ridge/', import.meta.url);
const { x, y } = JSON.parse(readFileSync(new URL('golden.json', files), 'utf8')) as { x: number; y: number };
const bytes = new Uint8Array(readFileSync(new URL('golden.ridge', files)));
const [before, now] = [await decodeRidgeTile(bytes, { x, y }), await readTile(bytes, x, y)];

const RAMP = new Uint8Array(1024).fill(255);
/** What v1 draws at a pixel in an even wind, m/s: what a glider climbs, 0 on clear ground, null where it hatches. */
function climbBefore(column: number, row: number, [u, v]: readonly [number, number], stable: number): number | null {
  const everywhere = (value: number) => new Float32Array(LATTICE ** 2).fill(value);
  const wind = {
    u: everywhere(u),
    v: everywhere(v),
    gust: everywhere(5),
    stable: new Uint8Array(LATTICE ** 2).fill(stable),
    night: new Uint8Array(LATTICE ** 2)
  };
  const [state, sample] = [new Uint8Array(1), { index: 0, mps: null as number | null }];
  const image = { width: 1, height: 1, data: new Uint8ClampedArray(1), sample };
  renderRidgeTile(10, x, y, () => before, wind, RAMP, 5, state, { image, drawX: -column, drawY: -row });
  if (state[0] === RidgeState.Climb) return sample.mps;
  return state[0] === RidgeState.Clear ? 0 : null;
}
const PIXELS = Array.from({ length: 160 }, (_, i) => [(i * 197) % 512, (i * 331) % 512] as const);
const WINDS = [0, 45, 90, 135, 180, 225, 270, 315].map(degrees => {
  const turn = (degrees * Math.PI) / 180;
  return [4 * Math.sin(turn), 4 * Math.cos(turn)] as const;
});

it('reads the same files', () => {
  expect(RELEASE).toBe(RIDGE_BUILD);
});
it('climbs as much on every face, as long as no hill upwind shelters it', () => {
  let count = 0;
  for (const wind of WINDS)
    for (const [column, row] of PIXELS) {
      const climb = climbOn(now(column, row), { wind, gust: 5, stability: STABLE_NONE });
      expect(climb, `${column}, ${row} in ${wind.join()}`).toBeCloseTo(climbBefore(column, row, wind, STABLE_NONE)!, 5);
      if (climb) count++;
    }
  expect(count).toBeGreaterThan(0);
});
it('has no lift where v1 says that stable air holds it down', () => {
  const [wind] = WINDS;
  for (const [column, row] of PIXELS) {
    const said = climbBefore(column, row, wind!, STABLE_STRONG);
    if (said === null) expect(climbOn(now(column, row), { wind: wind!, gust: 5, stability: STABLE_STRONG })).toBe(0);
  }
});
