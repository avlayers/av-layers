import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '@av/client';
import { latLon, metresPerUnit, xy, type Box } from '@av/pilot';
import { answerOf, evenly, mapSourceWith, varying } from '../../../test/mapsource.ts';
import { unserved, valueOf } from '../../reading.ts';
import { distanceM } from '@av/contracts/geometry';
import { linesAt, pressureLattice } from './lines.ts';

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

describe('pressure points on wide views (#1990)', () => {
  // A view 5,000 km wide at its south edge, as for v1.
  const [x0, y1] = xy(42, -15);
  const [x1, y0] = xy(58, 45);
  const WIDE: Box = [x0, y0, x1, y1];
  const km = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => distanceM(a, b) / 1000;

  it("spaces the field's points at most 350 km apart, and keeps a close view on 8 x 8", () => {
    const { cols, rows } = pressureLattice(WIDE);
    const south = (i: number) => latLon([x0 + ((x1 - x0) * i) / (cols - 1), y1]);
    expect(cols * rows).toBeLessThanOrEqual(192);
    expect(km(south(0), south(1))).toBeLessThanOrEqual(350);
    expect(km(latLon([x0, y0]), latLon([x0, y0 + (y1 - y0) / (rows - 1)]))).toBeLessThanOrEqual(350);
    expect(pressureLattice(BOX)).toMatchObject({ cols: 8, rows: 8 });
  });

  it('reads the points of a wide view from the field at the old resolution, and from one samples request of 8 x 8 without it', async () => {
    const samples = vi.fn(async (_build: unknown, { points }: { points: readonly unknown[] }) => ({
      points: points.map(() => ({ sample: { frames: [{ layers: { 'mslp-hpa': { status: 'valid', value: 1012 } } }] } }))
    }));
    const withField = mapSourceWith({
      layers: { 'mslp-hpa': varying(RISING) },
      samples: samples as unknown as ApiClient['samples']
    }).maps;
    const layer = vi.spyOn(withField, 'layer');
    await answerOf(() => linesAt(withField, 'pressure', 0, WIDE, { model: null }));
    expect(samples).not.toHaveBeenCalled();
    const { view } = layer.mock.calls[0]![1];
    const [vx0, vy0, vx1, vy1] = view.box;
    const { cols, rows } = pressureLattice(view.box);
    const across = Math.max(vx1 - vx0, vy1 - vy0) * metresPerUnit((vy0 + vy1) / 2);
    expect(cols * rows).toBeGreaterThan(64);
    // The same 64 cells across as the old 8 x 8 points read, so the denser points add no field requests.
    expect(view.metresPerPixel({} as never)).toBeCloseTo(across / 64, 6);
    const without = mapSourceWith({
      layers: { 'mslp-hpa': null },
      samples: samples as unknown as ApiClient['samples']
    }).maps;
    await answerOf(() => linesAt(without, 'pressure', 0, WIDE, { model: null }));
    expect(samples.mock.calls.map(([, { points }]) => points.length)).toEqual([64]);
  });
});
