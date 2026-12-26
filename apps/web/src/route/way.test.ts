import { expect, it } from 'vitest';
import { routeEast } from '../../../../packages/pilot/test/routes.ts';
import { restOn } from './way.ts';

it('the wing is at rest in a long glide of the second half', () => {
  const { way, metres } = routeEast([20, 3, 9]).flown;
  const at = restOn(way)!;
  const next = way.findIndex(([one]) => one > at);
  const [[from, high], [to, low]] = [way[next - 1]!, way[next]!];
  expect([at > metres / 2, to - from > 100, low < high]).toEqual([true, true, true]);
});
