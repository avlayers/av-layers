import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '@av/client';
import { latLon, xy, type Box } from '@av/pilot';
import { answerOf, evenly, mapSourceWith } from '../../../test/mapsource.ts';
import { unserved, valueOf } from '../../reading.ts';
import { linesAt, pressureLattice } from './lines.ts';
import { distanceM } from '@av/contracts/geometry';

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
/** The isobars if the pressure increases by 8 hPa for each degree to the north, and the last place with a value in a model that ends at `east`. */
async function isobars(east = Infinity) {
  let last = -Infinity;
  const samples = async (_build: unknown, { points }: { points: readonly Place[] }) => ({
    points: points.map(({ lat, lon }, index) => {
      if (lon > east) return { index, sample: { frames: [{ layers: {} }] } };
      last = Math.max(last, xy(lat, lon)[0]);
      return {
        index,
        sample: { frames: [{ layers: { 'mslp-hpa': { status: 'valid', value: 1012 + (lat - 47) * 8 } } }] }
      };
    })
  });
  const { maps } = mapSourceWith({
    layers: { 'mslp-hpa': evenly(0) },
    samples: samples as unknown as ApiClient['samples']
  });
  const { lines } = valueOf(await answerOf(() => linesAt(maps, 'pressure', 0, BOX, { model: null })))!;
  return { lines, last };
}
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
  const km = (a: Place, b: Place) => distanceM(a, b) / 1000;
  const grid = (cols: number, rows: number) =>
    Array.from({ length: cols * rows }, (_, n) =>
      latLon([x0 + ((x1 - x0) * (n % cols)) / (cols - 1), y0 + ((y1 - y0) * Math.floor(n / cols)) / (rows - 1)])
    );

  it('keeps the points at most 350 km apart in requests of at most 64, and a close view on the old 8 x 8 in one request', async () => {
    const { cols, rows } = pressureLattice(WIDE);
    const points = grid(cols, rows);
    const south = points.slice(-cols);
    expect(cols * rows).toBeLessThanOrEqual(192);
    expect(km(south[0]!, south[1]!)).toBeLessThanOrEqual(350);
    expect(km(points[0]!, points[cols]!)).toBeLessThanOrEqual(350);
    expect(pressureLattice(BOX)).toMatchObject({ cols: 8, rows: 8 });
  });

  it('closes a ring around a 600 km low that the old 8 x 8 points missed', async () => {
    const { cols, rows } = pressureLattice(WIDE);
    const fresh = grid(cols, rows);
    const old = grid(8, 8);
    const centres = fresh
      .flatMap((p, n) =>
        n % cols < cols - 1 && n < fresh.length - cols
          ? [{ lat: (p.lat + fresh[n + cols + 1]!.lat) / 2, lon: (p.lon + fresh[n + cols + 1]!.lon) / 2 }]
          : []
      )
      .filter(c => c.lat > 46 && c.lat < 54 && c.lon > -10 && c.lon < 40);
    const centre = centres.reduce((best, c) =>
      Math.min(...old.map(p => km(p, c))) > Math.min(...old.map(p => km(p, best))) ? c : best
    );
    const pressure = (p: Place) => 1012 - 8 * Math.exp(-(km(p, centre) ** 2) / (2 * 255 ** 2));
    expect(Math.min(...old.map(pressure))).toBeGreaterThan(1008);
    const asked: number[] = [];
    const samples = async (_build: unknown, { points }: { points: readonly Place[] }) => {
      asked.push(points.length);
      return {
        points: points.map((point, index) => ({
          index,
          sample: { frames: [{ layers: { 'mslp-hpa': { status: 'valid', value: pressure(point) } } }] }
        }))
      };
    };
    const { maps } = mapSourceWith({
      layers: { 'mslp-hpa': evenly(0) },
      samples: samples as unknown as ApiClient['samples']
    });
    const { lines } = valueOf(await answerOf(() => linesAt(maps, 'pressure', 0, WIDE, { model: null })))!;
    expect(Math.max(...asked)).toBeLessThanOrEqual(64);
    const [cx, cy] = xy(centre.lat, centre.lon);
    const rings = lines.filter(
      ({ value, points }) =>
        value === 1008 &&
        distanceM(latLon(points[0]!), latLon(points.at(-1)!)) < 1000 &&
        Math.min(...points.map(([x]) => x)) < cx &&
        Math.max(...points.map(([x]) => x)) > cx &&
        Math.min(...points.map(([, y]) => y)) < cy &&
        Math.max(...points.map(([, y]) => y)) > cy
    );
    expect(rings).toHaveLength(1);
  });
});
