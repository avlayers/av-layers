import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { distanceM, gridSpacingM, type Grid } from '@av/contracts/geometry';
import { convergenceScale } from '@av/contracts/layers';
import type { ApiClient } from '@av/client';
import { latLon, metresPerUnit, xy, type Box } from '@av/pilot';
import { answerOf, evenly, mapSourceWith, varying } from '../../../test/mapsource.ts';
import { unserved, valueOf } from '../../reading.ts';
import { viewOf } from '../view.ts';
import { linesAt, meetings } from './lines.ts';
import { pressureLattice } from './pressure.ts';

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

describe('strong convergence lines', () => {
  /** Cells of 0.02 degrees, about 2 km, fine enough for convergence lines. */
  const FINE: Grid = {
    kind: 'regular-latlon',
    ...{ lon0: 11, lat0: 47.4, dx: 0.02, dy: -0.02, width: 80, height: 40 },
    ...{ earthRadiusM: 6_371_229, wrapLongitude: false }
  };
  const scale = convergenceScale(gridSpacingM(FINE));
  /** A ridge of updraft along 47 N, `peak(lon)` shares of the top of the scale on its crest. */
  const ridge = (peak: (lon: number) => number) => {
    const mosaic = varying((lat, lon) => peak(lon) * scale * Math.exp(-(((lat - 47) / 0.04) ** 2)), FINE);
    return meetings({ mosaic, grid: FINE, reduction: {} as never /* meetings reads no reduction */ });
  };
  it('is bold as a whole where the updraft is over the bold level for a long stretch', () => {
    const lines = ridge(lon => (lon > 11.4 && lon < 11.8 ? 1.2 : 0.6));
    expect(lines.map(({ value }) => value)).toEqual([1]);
  });
  it('is thin where the updraft is over the bold level only at a cell or two', () => {
    const lines = ridge(lon => (Math.abs(lon - 11.6) < 0.02 ? 1.2 : 0.6));
    expect(lines.map(({ value }) => value)).toEqual([0]);
  });
});

describe('pressure points on wide views (#1990)', () => {
  // A view 5,000 km wide at its south edge, on a field of one-degree cells.
  const [x0, y1] = xy(40, -15);
  const [x1, y0] = xy(58, 45);
  const WIDE: Box = [x0, y0, x1, y1];
  const EUROPE = {
    kind: 'regular-latlon',
    lon0: -30,
    lat0: 75,
    dx: 1,
    dy: -1,
    width: 90,
    height: 45,
    earthRadiusM: 6_371_229,
    wrapLongitude: false
  } as const;
  const km = (a: Place, b: Place) => distanceM(a, b) / 1000;
  /** Points over the box the map reads for `WIDE`, as the lines place them. */
  const grid = (cols: number, rows: number, [a, b, c, d]: Box = viewOf(WIDE).box) =>
    Array.from({ length: cols * rows }, (_, n) =>
      latLon([a + ((c - a) * (n % cols)) / (cols - 1), b + ((d - b) * Math.floor(n / cols)) / (rows - 1)])
    );

  it('reads the field at most 350 km apart, and a close view on the old 8 x 8', () => {
    const { cols, rows } = pressureLattice(viewOf(WIDE).box);
    const points = grid(cols, rows);
    const south = points.slice(-cols);
    expect(km(south[0]!, south[1]!)).toBeLessThanOrEqual(350);
    expect(km(points[0]!, points[cols]!)).toBeLessThanOrEqual(350);
    expect(pressureLattice(BOX)).toEqual({ cols: 8, rows: 8 });
  });

  it('closes a ring around a 600 km low that the old 8 x 8 points missed, with no samples request', async () => {
    // The middle of the old lattice cell nearest the centre of the view.
    const old = grid(8, 8);
    const [a, b, c, d] = viewOf(WIDE).box;
    const centre = latLon([a + ((c - a) * 3.5) / 7, b + ((d - b) * 3.5) / 7]);
    const pressure = (p: Place) => 1012 - 8 * Math.exp(-(km(p, centre) ** 2) / (2 * 255 ** 2));
    expect(Math.min(...old.map(pressure))).toBeGreaterThan(1008);
    const samples = vi.fn();
    const { maps } = mapSourceWith({
      grid: EUROPE,
      layers: { 'mslp-hpa': varying((lat, lon) => pressure({ lat, lon }), EUROPE) },
      samples
    });
    const { lines } = valueOf(await answerOf(() => linesAt(maps, 'pressure', 0, WIDE, { model: null })))!;
    expect(samples).not.toHaveBeenCalled();
    const [cx, cy] = xy(centre.lat, centre.lon);
    const rings = lines.filter(
      ({ value, points }) =>
        value === 1008 &&
        Math.min(...points.map(([x]) => x)) < cx &&
        Math.max(...points.map(([x]) => x)) > cx &&
        Math.min(...points.map(([, y]) => y)) < cy &&
        Math.max(...points.map(([, y]) => y)) > cy
    );
    expect(rings).toHaveLength(1);
  });

  it('traces points just past 8 x 8 no coarser than the old 8 x 8', async () => {
    const [a, d] = xy(44, 0);
    const [c, b] = xy(56, 30);
    const MID: Box = [a, b, c, d];
    const read = viewOf(MID).box;
    const { cols, rows } = pressureLattice(read);
    expect(Math.max(cols, rows)).toBeGreaterThan(8);
    expect(Math.max(cols, rows)).toBeLessThan(15);
    // North-south lines: one vertex for each row of trace cells, which are no longer than the old cells along the longer side.
    const { maps } = mapSourceWith({ grid: EUROPE, layers: { 'mslp-hpa': varying((_, lon) => 1000 + lon, EUROPE) } });
    const { lines } = valueOf(await answerOf(() => linesAt(maps, 'pressure', 0, MID, { model: null })))!;
    expect(lines.length).toBeGreaterThan(1);
    const oldCell = Math.max(read[2] - read[0], read[3] - read[1]) / 28;
    for (const { points } of lines)
      for (let n = 1; n < points.length; n++)
        expect(Math.abs(points[n]![1] - points[n - 1]![1])).toBeLessThanOrEqual(oldCell * 1.001);
  });
});
