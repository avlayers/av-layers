import { expect, it } from 'vitest';
import { FINE_CELL, LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE, WIND_FINE_CELL_BYTES, decodeTileMask, encodeLift, encodeTileMask, toBytePlanes } from '@av/contracts/wind-data';
import { STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, SUPPORT_CUMULUS } from '@av/contracts/layers';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { planSample, type SamplePlan } from '@av/contracts/sample-reduction';
import { flags, samplingPlan, targetHeight, tileCellsForBounds, tilesForBounds, tilesForSamples, validFineCell, validateChunk, values } from './client-wind-sampling.ts';

/** Lift tile cells, interleaved; `stored` gives them as byte planes. */
const liftTile = () => {
  const bytes = new Uint8Array(LIFT_OVERVIEW_TILE_SIZE ** 2 * LIFT_OVERVIEW_CELL_BYTES), view = new DataView(bytes.buffer);
  for (let pos = 0; pos < bytes.length; pos += LIFT_OVERVIEW_CELL_BYTES) {
    view.setUint16(pos, encodeLift(1800), true); view.setUint16(pos + 2, encodeLift(900), true);
    view.setUint8(pos + 4, STATUS_VALID | SUPPORT_CUMULUS); view.setUint8(pos + 5, STATUS_NO_LIFT);
  }
  return bytes;
};
const stored = (cells: Uint8Array) => toBytePlanes(cells, LIFT_OVERVIEW_CELL_BYTES);

it('accepts lift pyramid tiles with valid flag bytes and rejects bad sizes and flags', () => {
  expect(validateChunk('lift-4', stored(liftTile()), 16, 2, false)).toBeInstanceOf(DataView);
  expect(() => validateChunk('lift-4', stored(liftTile()).subarray(6), 16, 2, false)).toThrow('Invalid lift chunk size');
  for (const [offset, flags] of [[4, STATUS_OUTSIDE | SUPPORT_CUMULUS], [5, STATUS_OUTSIDE | 0x04], [6 * 1023 + 5, 0x80 | 0x40 | 0x03]] as const) {
    const bytes = liftTile(); bytes[offset] = flags;
    expect(() => validateChunk('lift-4', stored(bytes), 16, 2, false)).toThrow('Invalid lift chunk');
  }
});

it('validates fine cells by their packed status, reserved byte and both lift flag bytes', () => {
  const bytes = new Uint8Array(WIND_FINE_CELL_BYTES), view = new DataView(bytes.buffer);
  view.setUint8(FINE_CELL.packed, STATUS_VALID | 16); view.setUint8(FINE_CELL.mslFlags, STATUS_VALID); view.setUint8(FINE_CELL.aglFlags, STATUS_NO_LIFT);
  expect(validFineCell(view, 0)).toBe(true);
  for (const [offset, value] of [[FINE_CELL.packed, STATUS_NO_LIFT | 16], [FINE_CELL.packed, 0x20], [9, 1], [FINE_CELL.mslFlags, STATUS_OUTSIDE | SUPPORT_CUMULUS], [FINE_CELL.aglFlags, 0x80 | 0x40 | 0x03]] as const) {
    const copy = Uint8Array.from(bytes); copy[offset] = value;
    expect(validFineCell(new DataView(copy.buffer), 0)).toBe(false);
  }
});

it('returns logical tiles with their storage slots for masked grids and honours the chunk cap', () => {
  const grid = { kind: 'regular-latlon' as const, width: 64 * 4, height: 64 * 2, lon0: 0, lat0: 0, dx: 0.25, dy: 0.25, earthRadiusM: 6371000, wrapLongitude: false };
  // Tiles 1, 2, 5 and 6 of a 4 × 2 grid are stored, in slots 0..3.
  const mask = decodeTileMask(encodeTileMask(Uint8Array.of(0b0110_0110), 8), 8)!;
  // Fine x 80..150 and y 10..90 touch tiles 1, 2, 5 and 6.
  const bounds = [20, 2.5, 37.5, 22.5] as const;
  expect(tileCellsForBounds(grid, bounds, 64, 0, mask)).toEqual([{ logical: 1, slot: 0 }, { logical: 2, slot: 1 }, { logical: 5, slot: 2 }, { logical: 6, slot: 3 }]);
  expect(tilesForBounds(grid, bounds, 64, 0, mask)).toEqual([0, 1, 2, 3]);
  expect(tileCellsForBounds(grid, bounds, 64, 0, mask, 3)).toBeNull();
  expect(tileCellsForBounds(grid, [0, 0, 0.1, 0.1], 64, 0, mask)).toEqual([]);
  // Views wider than 180° list every stored tile.
  expect(tileCellsForBounds(grid, [-170, -80, 170, 80], 64, 2, mask)?.map(cell => cell.logical)).toEqual([1, 2, 5, 6]);
  expect(tileCellsForBounds(grid, [-170, -80, 170, 80], 64, 2, mask, 3)).toBeNull();
});

it('keeps all four projected donors across a tile corner and maps sparse slots once', () => {
  const grid = { kind: 'lambert-conformal' as const, width: 32, height: 32, earthRadiusM: 6370000, centralMeridianDeg: -120,
    latitudeOfOriginDeg: 47, standardParallel1Deg: 45, standardParallel2Deg: 49, x0M: 0, y0M: 0, dxM: 3000, dyM: 3000, wrapLongitude: false as const };
  const { lat, lon } = prepareGridGeometry(grid).gridToGeographic(15.9, 15.1)!;
  const samples = [{ latitudes: [lat], longitudes: [lon] }];
  expect(tilesForSamples(grid, samples, 16)).toEqual([0, 1, 2, 3]);
  const mask = decodeTileMask(encodeTileMask(Uint8Array.of(0b1010), 4), 4)!;
  expect(tilesForSamples(grid, samples, 16, mask)).toEqual([0, 1]);
});

it('isolates fine and native scratch plans on projected grids and keeps prepared coefficients', () => {
  const lambert = { kind: 'lambert-conformal' as const, width: 32, height: 32, earthRadiusM: 6370000, centralMeridianDeg: -120,
    latitudeOfOriginDeg: 47, standardParallel1Deg: 45, standardParallel2Deg: 49, x0M: 0, y0M: 0, dxM: 3000, dyM: 3000, wrapLongitude: false as const };
  const rotated = { kind: 'rotated-latlon' as const, width: 32, height: 32, earthRadiusM: 6370000, lon0: -10, lat0: -5,
    dx: 0.1, dy: 0.1, wrapLongitude: false as const, southPoleLatDeg: -39.25, southPoleLonDeg: 18 };
  const native = prepareGridGeometry(lambert), fine = prepareGridGeometry(rotated);
  const a = native.gridToGeographic(15.75, 15.25)!, b = fine.gridToGeographic(1.5, 2.75)!;
  const left = samplingPlan(lambert, native, a.lat, a.lon, 0)!;
  const right = samplingPlan(rotated, fine, b.lat, b.lon, 1)!;
  expect(left).toEqual(planSample(lambert, a.lat, a.lon));
  expect(right).toEqual(planSample(rotated, b.lat, b.lon));
  expect(right.contributors.map(c => c.index)).toEqual([65, 66, 97, 98]);
  lambert.dxM *= 2;
  expect(samplingPlan(lambert, native, a.lat, a.lon, 0)!.contributors.map(c => c.index)).toEqual([495, 496, 527, 528]);
  expect(planSample(lambert, a.lat, a.lon)!.contributors.map(c => c.index)).toEqual([487, 488, 519, 520]);
  expect(right).toEqual(planSample(rotated, b.lat, b.lon));
});

it('targetHeight reads weights and coordinates from the passed plan, not scratch slot 1', () => {
  const grid = { kind: 'regular-latlon' as const, width: 8, height: 8, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
  const geometry = prepareGridGeometry(grid);
  // Populate slot 1 with contributor 0 heavily weighted (0.81) and contributor 3 tiny (0.01).
  const slot1 = samplingPlan(grid, geometry, 0.1, 0.1, 1)!;
  expect(slot1.contributors[0]!.weight).toBeCloseTo(0.81, 6);
  // Populate slot 0 with the opposite weighting: contributor 0 tiny (0.01), contributor 3 heavily weighted (0.81).
  const slot0 = samplingPlan(grid, geometry, 3.9, 3.9, 0)!;
  expect(slot0.contributors[3]!.weight).toBeCloseTo(0.81, 6);

  // 1. Missing contributor: nearest selection must use slot 0's weights (contributor 3), not slot 1's (contributor 0).
  values.set([100, 0, 200, 900]);
  flags.set([STATUS_VALID, STATUS_UNAVAILABLE, STATUS_VALID, STATUS_VALID]);
  expect(targetHeight(slot0, 100, 'agl')).toEqual({ value: 1000, status: STATUS_VALID });

  // 2. Lift no-lift weight threshold must sum slot 0's contributor weights, not slot 1's.
  values.set([0, 1200, 1400, 1600]);
  flags.set([STATUS_NO_LIFT, STATUS_VALID, STATUS_VALID, STATUS_VALID]);
  const validLift = targetHeight(slot0, 'lift');
  expect(validLift.status).toBe(STATUS_VALID);
  expect(validLift.value).toBeCloseTo(1200 * 0.09 + 1400 * 0.09 + 1600 * 0.81, 6);

  flags.set([STATUS_VALID, STATUS_VALID, STATUS_VALID, STATUS_NO_LIFT]);
  expect(targetHeight(slot0, 'lift')).toEqual({ value: null, status: STATUS_NO_LIFT });

  // 3. Standalone SamplePlan (independent of scratch slots) uses its own weights and row/column tie-breakers.
  // With equal weights and a missing third contributor, tie-break prefers smaller (row, column) -> contributor 1.
  const standaloneWithMissing: SamplePlan = {
    contributors: [
      { index: 10, row: 5, column: 5, weight: 0.4 },
      { index: 1, row: 1, column: 2, weight: 0.4 },
      { index: 2, row: 2, column: 2, weight: 0.2 }
    ],
    byteRange: { offset: 0, length: 0 }
  };
  values.set([300, 700, 0, 0]);
  flags.set([STATUS_VALID, STATUS_VALID, STATUS_UNAVAILABLE, 0]);
  expect(targetHeight(standaloneWithMissing, 50, 'agl')).toEqual({ value: 750, status: STATUS_VALID });

  // Standalone lift check: weight 0.6 of STATUS_NO_LIFT exceeds 0.5 threshold regardless of slot 1.
  const standaloneLift: SamplePlan = {
    contributors: [
      { index: 0, row: 0, column: 0, weight: 0.4 },
      { index: 1, row: 0, column: 1, weight: 0.6 }
    ],
    byteRange: { offset: 0, length: 0 }
  };
  values.set([1500, 0, 0, 0]);
  flags.set([STATUS_VALID, STATUS_NO_LIFT, 0, 0]);
  expect(targetHeight(standaloneLift, 'lift')).toEqual({ value: null, status: STATUS_NO_LIFT });
});
