import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ApiClient } from '@av/client';
import { latLon, metresPerUnit, xy, type Box } from '@av/pilot';
import { answerOf, evenly, mapSourceWith, varying } from '../../../test/mapsource.ts';
import { unserved, valueOf } from '../../reading.ts';
import { linesAt } from './lines.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const BOX: Box = [195_000, 129_000, 196_000, 130_000];

interface Place {
  readonly lat: number;
  readonly lon: number;
}
const RISING = (lat: number): number => 1012 + (lat - 47) * 8;
/** The isobars from `/samples` if the pressure increases by 8 hPa for each degree to the north, and the last place with a value in a model that ends at `east`. */
async function isobars(east = Infinity) {
  let last = -Infinity;
  const samples = async (_build: unknown, { points }: { points: readonly Place[] }) => ({
    points: points.map(({ lat, lon }) => {
      if (lon > east) return { sample: { frames: [{ layers: {} }] } };
      last = Math.max(last, xy(lat, lon)[0]);
      return { sample: { frames: [{ layers: { 'mslp-hpa': { status: 'valid', value: RISING(lat) } } }] } };
    })
  });
  const { maps } = mapSourceWith({
    layers: { 'mslp-hpa': null },
    samples: samples as unknown as ApiClient['samples']
  });
  const { lines } = valueOf(await answerOf(() => linesAt(maps, 'pressure', 0, BOX, { model: null })))!;
  return { lines, last };
}
it('reads the pressure from its map-data field, with no samples request', async () => {
  const samples = vi.fn();
  const { maps } = mapSourceWith({ layers: { 'mslp-hpa': varying(RISING) }, samples });
  const layer = vi.spyOn(maps, 'layer');
  const { lines } = valueOf(await answerOf(() => linesAt(maps, 'pressure', 0, BOX, { model: null })))!;
  expect(samples).not.toHaveBeenCalled();
  // 64 field cells across the longer side of the view, a few for each point, not the level that the map draws at.
  const { view } = layer.mock.calls[0]![1];
  const [x0, y0, x1, y1] = view.box;
  const across = Math.max(x1 - x0, y1 - y0) * metresPerUnit((y0 + y1) / 2);
  expect(view.metresPerPixel({} as never)).toBeCloseTo(across / 64, 6);
  const rounded = (drawn: typeof lines) =>
    drawn.map(({ value, points }) => ({
      value,
      points: points.map(point => point.map(v => Math.round(v * 1e6) / 1e6))
    }));
  expect(rounded(lines)).toEqual(rounded((await isobars()).lines));
});
it('draws an isobar for every second hPa, where the pressure has this value', async () => {
  const { lines } = await isobars();
  expect(lines.length).toBeGreaterThan(1);
  for (const { value, points } of lines) {
    expect(value! % 2).toBe(0);
    const [, y] = xy(47 + (value! - 1012) / 8, 11);
    /* the lines are about 370 units apart */
    for (const point of points) expect(Math.abs(point[1] - y)).toBeLessThan(20);
  }
});
it('draws them up to the last place with a value', async () => {
  for (const share of [0.3, 0.7]) {
    const { lines, last } = await isobars(latLon([BOX[0] + share * (BOX[2] - BOX[0]), BOX[1]]).lon);
    expect(Math.max(...lines[0]!.points.map(([x]) => x)), String(share)).toBeCloseTo(last, 0);
  }
});
it('has no convergence lines on a grid that is too coarse for them', () => {
  const { maps } = mapSourceWith({ layers: { 'bl-convergence': evenly(0) } });
  expect(linesAt(maps, 'meeting', 0, BOX, { model: null })).toEqual(unserved('meeting'));
});
