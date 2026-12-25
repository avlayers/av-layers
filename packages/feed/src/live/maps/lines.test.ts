import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ApiClient } from '@av/client';
import { xy, type Box } from '@av/pilot';
import { answerOf, evenly, mapSourceWith } from '../../../test/mapsource.ts';
import { unserved, valueOf } from '../../reading.ts';
import { linesAt } from './lines.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const BOX: Box = [195_000, 129_000, 196_000, 130_000];

it('draws an isobar for every second hPa, where the pressure has this value', async () => {
  /* the pressure increases by 8 hPa for each degree to the north */
  const pressureAt = (lat: number): number => 1012 + (lat - 47) * 8;
  const samples = vi.fn(async (_build: unknown, { points }: { points: readonly { lat: number }[] }) => ({
    points: points.map(({ lat }) => ({
      sample: { frames: [{ layers: { 'mslp-hpa': { status: 'valid', value: pressureAt(lat) } } }] }
    }))
  }));
  const { maps } = mapSourceWith({
    layers: { 'mslp-hpa': evenly(0) },
    samples: samples as unknown as ApiClient['samples']
  });
  const answer = await answerOf(() => linesAt(maps, 'pressure', 0, BOX, { model: null }));
  const { lines } = valueOf(answer)!;
  expect(lines.length).toBeGreaterThan(1);
  for (const { value, points } of lines) {
    expect(value! % 2).toBe(0);
    const [, y] = xy(47 + (value! - 1012) / 8, 11);
    /* the lines are about 370 units apart */
    for (const point of points) expect(Math.abs(point[1] - y)).toBeLessThan(20);
  }
});
it('says that a model has no pressure, or a grid too coarse for convergence lines', () => {
  const { maps } = mapSourceWith({});
  expect(linesAt(maps, 'pressure', 0, BOX, { model: null })).toEqual(unserved('layer'));
  expect(linesAt(maps, 'meeting', 0, BOX, { model: null })).toEqual(unserved('meeting'));
});
