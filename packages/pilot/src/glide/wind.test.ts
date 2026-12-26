import { expect, it, vi } from 'vitest';
import { blow, noon } from '../../test/noon.ts';
import { eastOf, X, Y } from '../../test/plain.ts';
import type { Pos } from '../geo.ts';
import { windFromColumns } from './wind.ts';

const CALM = noon({ speed: 0 });
const windy = { ...CALM, levels: CALM.levels.map(level => ({ ...level, ...blow(270, level.z / 100) })) };

it('has the wind of each place and height, and reads a column once', () => {
  const columnAt = vi.fn(([x]: Pos) => (x > X + 30 ? windy : CALM));
  const wind = windFromColumns(columnAt);
  const speeds = [2000, 3000].map(z => wind.at(...eastOf(60), z)![0] * 3.6);
  expect(speeds.map(Math.round)).toEqual([20, 30]);
  expect(wind.at(X, Y, 2000)).toEqual([0, 0]);
  wind.at(X + 1, Y, 3000);
  expect(columnAt).toHaveBeenCalledTimes(2);
});
it('is not known where a column is missing or has no wind', () => {
  const empty = { ...CALM, u: null, v: null, levels: [] };
  const at = (column: typeof empty | null | undefined) => windFromColumns(() => column).at(X, Y, 2000);
  expect([null, undefined, empty].map(at)).toEqual([null, null, null]);
});
