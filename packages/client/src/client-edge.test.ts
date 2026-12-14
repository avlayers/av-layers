import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { canonicalGridJson } from '@av/contracts';
import { prepareGridGeometry, type Grid } from '@av/contracts/geometry';
import { getProduct } from '@av/contracts/models';
import { starRatingModel } from '@av/forecast';
import { STAR_RATING_PARAMETERS } from '@av/soaring';
import { cellEdge, checkPointEdge, stormSearchEdge } from './client-edge.ts';
import type { PinnedBuild } from './client-types.ts';

const hash = (grid: Grid) => createHash('sha256').update(canonicalGridJson(grid)).digest('hex');
/** A build whose native surface is `model`'s grid and coverage, as a manifest names them. */
function build(model: string, change: { grid?: Grid; coverageId?: string; gridHash?: string } = {}): PinnedBuild {
  const product = getProduct(model)!, grid = change.grid ?? product.grid;
  const surface = { kind: 'native', grid, gridHash: hash(grid), coverage: { id: change.coverageId ?? product.coverageId, gridHash: change.gridHash ?? hash(grid) } };
  return { manifest: { model, surfaces: [surface] } } as unknown as PinnedBuild;
}
const at = (model: string, x: number, y: number) => prepareGridGeometry(getProduct(model)!.grid).gridToGeographic(x, y)!;
const GUDAURI = { lat: 42.478, lon: 44.478 }, TBILISI = { lat: 41.72, lon: 44.79 }, ZAQATALA = { lat: 41.63, lon: 46.64 };

describe('storm search edge', () => {
  it('marks a NOVA corner and clears its middle', () => {
    const nova = build('wrf-va-1km');
    expect(stormSearchEdge(nova, at('wrf-va-1km', 2, 2))).toBe(true);
    expect(stormSearchEdge(nova, at('wrf-va-1km', 155, 113))).toBe(true);
    // About 1 km cells on a convection-resolving grid: 30 km of ring, 5 km of the source's rain and a cell reach the side
    // from 34 cells in, not from 36.
    expect(stormSearchEdge(nova, at('wrf-va-1km', 34, 57))).toBe(true);
    expect(stormSearchEdge(nova, at('wrf-va-1km', 36, 57))).toBe(false);
    expect(stormSearchEdge(nova, { lat: 38.7, lon: -78.5 })).toBe(false);
    expect(stormSearchEdge(nova, { lat: 40.5, lon: -78.5 })).toBe(true);
  });

  it('never ends a longitude-wrapping grid in x, while its pole rows are edge', () => {
    const gfs = build('gfs'), { grid } = getProduct('gfs')!;
    for (const lon of [-180, -179.9, 179.9, 180]) expect(stormSearchEdge(gfs, { lat: 40, lon })).toBe(false);
    expect(stormSearchEdge(gfs, { lat: 89.9, lon: 0 })).toBe(true);
    const unwrapped = build('gfs', { grid: { ...grid, wrapLongitude: false } });
    expect(stormSearchEdge(unwrapped, { lat: 40, lon: 179.9 })).toBe(true);
    expect(stormSearchEdge(unwrapped, { lat: 40, lon: 0 })).toBe(false);
  });

  it('reaches av-wrf\'s Dagestan gap through its coverage mask', () => {
    const caucasus = build('av-wrf'), { grid } = getProduct('av-wrf')!;
    // Zaqatala sits 100 km inside the grid, near the excluded Russian cells.
    expect(stormSearchEdge(caucasus, ZAQATALA)).toBe(true);
    expect(cellEdge({ grid, geometry: prepareGridGeometry(grid), active: null }, 161, 140)).toBe(false);
    expect(stormSearchEdge(caucasus, TBILISI)).toBe(false);
    expect(stormSearchEdge(caucasus, GUDAURI)).toBe(true);
  });

  it('puts every point of a nest at its edge where its coverage differs from the inlined mask', () => {
    expect(stormSearchEdge(build('av-wrf', { coverageId: 'av-wrf-pilot-land-v2' }), TBILISI)).toBe(true);
    expect(stormSearchEdge(build('av-wrf', { gridHash: '0'.repeat(64) }), TBILISI)).toBe(true);
    // A model without a check model reads its geometry alone.
    expect(stormSearchEdge(build('icon-eu', { coverageId: 'other' }), TBILISI)).toBe(false);
  });

  it('reaches two cells on a coarse grid whose ring is one cell', () => {
    const grid: Grid = { kind: 'regular-latlon', width: 40, height: 41, earthRadiusM: 6371229, lon0: 0, lat0: 5, dx: 0.25, dy: -0.25, wrapLongitude: false };
    const geometry = prepareGridGeometry(grid), metres = geometry.rotationAndMetrics(0, 5)!.metersPerColumn;
    expect(Math.floor(STAR_RATING_PARAMETERS.stormRingRadiusM / metres)).toBe(1);
    const edge = (x: number) => cellEdge({ grid, geometry, active: null }, x, 20);
    // The ring holds the adjacent cells; one cell beyond them reaches the side two cells away.
    expect([0, 1, 2, 3, 20, 37, 38, 39].map(edge)).toEqual([true, true, false, false, false, false, true, true]);
    // Cells wider than the radius: the ring is the adjacent cells, so the edge is two cells in.
    const wide: Grid = { ...grid, dx: 0.5, dy: -0.5, lat0: 10 }, wideGeometry = prepareGridGeometry(wide);
    expect(Math.floor(STAR_RATING_PARAMETERS.stormRingRadiusM / wideGeometry.rotationAndMetrics(0, 5)!.metersPerColumn)).toBe(0);
    expect([1, 2, 37, 38].map(x => cellEdge({ grid: wide, geometry: wideGeometry, active: null }, x, 20))).toEqual([true, false, false, true]);
    const holes = new Uint8Array(Math.ceil(40 * 41 / 8)).fill(255), hole = 20 * 40 + 20;
    holes[hole >> 3]! &= ~(1 << (hole & 7));
    // An inactive cell reaches as far: across a side, and diagonally one cell past the adjacent ring, then by distance.
    expect([[18, 20], [17, 20], [18, 18], [17, 18]].map(([x, y]) => cellEdge({ grid, geometry, active: holes }, x!, y!))).toEqual([true, false, true, false]);
  });

  it('adds the rain neighbourhood exactly where the writer reads one', () => {
    // The writer's convection-resolving class (`starRatingModel`) against the reach: GFS and ICON-EU reach 30 km plus a cell, RRFS 35 km.
    for (const model of ['gfs', 'icon-eu', 'rrfs', 'wrf-va-1km', 'av-wrf']) {
      const product = getProduct(model)!, { grid } = product, geometry = prepareGridGeometry(grid);
      const metres = geometry.rotationAndMetrics(...(({ lat, lon }) => [lat, lon] as const)(geometry.gridToGeographic(grid.width >> 1, grid.height >> 1)!))!.metersPerRow;
      const cells = Math.ceil((STAR_RATING_PARAMETERS.stormRingRadiusM + (starRatingModel(product, 0).convectionResolving ? STAR_RATING_PARAMETERS.rainRadiusM : 0)) / metres);
      const edge = (y: number) => cellEdge({ grid, geometry, active: null }, grid.width >> 1, y);
      expect([edge(cells - 1), edge(cells + 2)], model).toEqual([true, false]);
    }
  });

  it('marks Gudauri where ICON-EU\'s own storm search reaches its Russian exclusion, and clears Tbilisi', () => {
    const caucasus = build('av-wrf'), iconEu = build('icon-eu');
    expect(checkPointEdge(caucasus, iconEu, GUDAURI)).toBe(true);
    expect(checkPointEdge(caucasus, iconEu, TBILISI)).toBe(false);
    expect(checkPointEdge(caucasus, build('icon-eu', { gridHash: '0'.repeat(64) }), TBILISI)).toBe(true);
    expect(checkPointEdge(caucasus, build('gfs'), TBILISI)).toBe(true);
    expect(checkPointEdge(caucasus, iconEu, { lat: 50, lon: 44 })).toBe(true);
  });
});
