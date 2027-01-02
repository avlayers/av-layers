import { describe, expect, it } from 'vitest';
import {
  CLOUD_SUPPORT_MASK, LAYER_IDS, LAYERS, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID, SUPPORT_CLOUD_CAPPED, SUPPORT_CUMULUS,
  SUPPORT_OVERDEVELOPED, SUPPORT_PARCEL_CROSSING, SUPPORT_PROFILE_TOP, type RegularLatLonGrid
} from './index.js';
import { planPreparedSample, planSample, publishedReduction, sampleCells, sampleCellsWithSpec, sampleScratch } from './sample-reduction.js';

const regularGrid = (overrides: Partial<RegularLatLonGrid> = {}): RegularLatLonGrid => ({
  kind: 'regular-latlon', earthRadiusM: 6371229, width: 2, height: 2, lon0: 0, lat0: 1, dx: 1, dy: -1, wrapLongitude: false, ...overrides
});

it('matches registry sampling with published descriptors for every layer', () => {
  const plan = planSample(regularGrid(), 1, 0.25)!;
  for (const layer of LAYER_IDS) {
    const spec = LAYERS[layer];
    const reduction = publishedReduction(layer, spec);
    for (const flags of spec.supportsNoLift ? [STATUS_VALID, STATUS_NO_LIFT] : [STATUS_VALID]) {
      const cells = [{ value: 2, flags: STATUS_VALID }, { value: 6, flags }];
      expect(sampleCellsWithSpec(plan, cells, reduction), layer).toEqual(sampleCells(plan, cells, layer));
    }
  }
});

it('retains owned plans across one-, two- and four-donor scratch reads at the seam', () => {
  const grid = regularGrid({ width: 4, lon0: -180, dx: 90, wrapLongitude: true });
  const retained = planSample(grid, 0.75, 135);
  const scratch = sampleScratch();
  const at = (lat: number, lon: number) => planPreparedSample(grid, null, lat, lon, scratch);
  const seam = at(0.75, 135)!;
  const cells = seam.contributors.slice();
  expect(seam).toEqual({ contributors: [
    { row: 0, column: 3, index: 3, weight: 0.375 }, { row: 0, column: 0, index: 0, weight: 0.375 },
    { row: 1, column: 3, index: 7, weight: 0.125 }, { row: 1, column: 0, index: 4, weight: 0.125 }
  ], byteRange: { offset: 0, length: 40 } });
  expect(at(0, 180 - 1e-11)).toEqual({ contributors: [{ row: 1, column: 0, index: 4, weight: 1 }], byteRange: { offset: 20, length: 5 } });
  expect(at(0, -135)).toEqual({ contributors: [
    { row: 1, column: 0, index: 4, weight: 0.5 }, { row: 1, column: 1, index: 5, weight: 0.5 }
  ], byteRange: { offset: 20, length: 10 } });
  expect(at(NaN, -180)).toBeNull();
  expect(at(-0.1, 0)).toBeNull();
  expect(at(0.75, 135)).toBe(seam);
  cells.forEach((cell, i) => expect(seam.contributors[i]).toBe(cell));
  expect(retained).toEqual(seam);
});

describe('sampleCells cloud-support reduction (#586)', () => {
  it('takes cloud support from the dominant donor without letting a 0.1% OD/Cu donor assert local OD', () => {
    const grid = regularGrid();
    const values = [2.0, 2.5, 2.0, 2.5];
    const flags = [
      STATUS_VALID | SUPPORT_PARCEL_CROSSING,
      STATUS_VALID | SUPPORT_PROFILE_TOP | SUPPORT_CUMULUS | SUPPORT_OVERDEVELOPED | SUPPORT_CLOUD_CAPPED,
      STATUS_VALID,
      STATUS_VALID | SUPPORT_OVERDEVELOPED
    ];
    const sampleAt = (lat: number, lon: number) => {
      const plan = planSample(grid, lat, lon)!;
      return sampleCells(plan, plan.contributors.map(c => ({ value: values[c.index]!, flags: flags[c.index]! })), 'thermal-velocity');
    };

    // 99.9% blue (cell 0) + 0.1% OD/Cu (cell 1) on the top edge: local cloud support stays 0, non-cloud provenance is preserved.
    const almostBlue = sampleAt(1, 0.001);
    expect(almostBlue).toMatchObject({ status: STATUS_VALID, interpolated: true });
    expect(almostBlue.value).toBeCloseTo(2.0005, 6);
    expect(almostBlue.support & CLOUD_SUPPORT_MASK).toBe(0);
    expect(almostBlue.support & (SUPPORT_PARCEL_CROSSING | SUPPORT_PROFILE_TOP)).toBe(SUPPORT_PARCEL_CROSSING | SUPPORT_PROFILE_TOP);

    // 4-donor interior point with ~99.8% blue (cell 0) + ~0.1% OD/Cu (cell 1) + ~0.1% blue (cell 2) + ~0.0001% OD (cell 3).
    const interiorBlue = sampleAt(0.999, 0.001);
    expect(interiorBlue.support & CLOUD_SUPPORT_MASK).toBe(0);
    expect(interiorBlue.interpolated).toBe(true);

    // 0.1% blue (cell 0) + 99.9% Cu/OD/capped (cell 1): dominant donor's cloud flags are preserved.
    const almostOd = sampleAt(1, 0.999);
    expect(almostOd.support & CLOUD_SUPPORT_MASK).toBe(SUPPORT_CUMULUS | SUPPORT_OVERDEVELOPED | SUPPORT_CLOUD_CAPPED);
    expect((almostOd.support & SUPPORT_OVERDEVELOPED) !== 0).toBe(true);

    // Exact 50/50 tie breaks by nearerContributor (lowest row, then lowest column -> cell 0 wins over cell 1).
    const tie = sampleAt(1, 0.5);
    expect(tie.support & CLOUD_SUPPORT_MASK).toBe(0);
    expect(tie.support & (SUPPORT_PARCEL_CROSSING | SUPPORT_PROFILE_TOP)).toBe(SUPPORT_PARCEL_CROSSING | SUPPORT_PROFILE_TOP);
  });

  it('preserves domain-edge reduction and antimeridian wrapping dominant-donor cloud flags', () => {
    const edgeGrid = regularGrid({ width: 2, height: 2, lon0: 10, lat0: 45, dx: 1, dy: -1, wrapLongitude: false });
    const edgeValues = [1.5, 2.0, 1.5, 2.5];
    const edgeFlags = [STATUS_VALID, STATUS_VALID | SUPPORT_OVERDEVELOPED, STATUS_VALID | SUPPORT_CUMULUS, STATUS_VALID];
    // East/south corner (single donor, cell 3): blue, no leakage from adjacent cells.
    const cornerPlan = planSample(edgeGrid, 44, 11)!;
    expect(cornerPlan.contributors).toHaveLength(1);
    const corner = sampleCells(cornerPlan, cornerPlan.contributors.map(c => ({ value: edgeValues[c.index]!, flags: edgeFlags[c.index]! })), 'thermal-velocity');
    expect(corner).toMatchObject({ value: 2.5, status: STATUS_VALID, support: 0, interpolated: false });
    // South edge (two donors: 99.9% cell 3 blue + 0.1% cell 2 Cu): cloud support stays 0.
    const southEdgePlan = planSample(edgeGrid, 44, 10.999)!;
    expect(southEdgePlan.contributors).toHaveLength(2);
    const southEdge = sampleCells(southEdgePlan, southEdgePlan.contributors.map(c => ({ value: edgeValues[c.index]!, flags: edgeFlags[c.index]! })), 'thermal-velocity');
    expect(southEdge.support & CLOUD_SUPPORT_MASK).toBe(0);

    // Antimeridian wrapping grid: 4 columns at lon -180, -90, 0, 90 (dx = 90); lon = 90..180 wraps column 3 -> column 0.
    const wrapGrid = regularGrid({ width: 4, height: 2, lon0: -180, lat0: 10, dx: 90, dy: -10, wrapLongitude: true });
    const wrapValues = [2.5, 1.0, 1.0, 2.0, 2.5, 1.0, 1.0, 2.0];
    const wrapFlags = [
      STATUS_VALID | SUPPORT_OVERDEVELOPED | SUPPORT_CUMULUS, STATUS_VALID, STATUS_VALID, STATUS_VALID,
      STATUS_VALID | SUPPORT_OVERDEVELOPED, STATUS_VALID, STATUS_VALID, STATUS_VALID
    ];
    const sampleWrap = (lat: number, lon: number) => {
      const plan = planSample(wrapGrid, lat, lon)!;
      return sampleCells(plan, plan.contributors.map(c => ({ value: wrapValues[c.index]!, flags: wrapFlags[c.index]! })), 'thermal-velocity');
    };
    // 99.9% column 3 (blue) + 0.1% column 0 (OD/Cu) across the antimeridian -> overdeveloped is false.
    const wrapBlue = sampleWrap(10, 90 + 90 * 0.001);
    expect(wrapBlue.support & CLOUD_SUPPORT_MASK).toBe(0);
    // 0.1% column 3 (blue) + 99.9% column 0 (OD/Cu) across the antimeridian -> overdeveloped is true.
    const wrapOd = sampleWrap(10, 90 + 90 * 0.999);
    expect(wrapOd.support & CLOUD_SUPPORT_MASK).toBe(SUPPORT_OVERDEVELOPED | SUPPORT_CUMULUS);
    // Exact 50/50 tie across the antimeridian: column 0 < column 3 wins nearerContributor tie-break.
    const wrapTie = sampleWrap(10, 135);
    expect(wrapTie.support & CLOUD_SUPPORT_MASK).toBe(SUPPORT_OVERDEVELOPED | SUPPORT_CUMULUS);
  });

  it('preserves takeNearest and noLiftWeight > 0.5 invariants', () => {
    const grid = regularGrid();
    // takeNearest: unavailable neighbor forces nearest contributor (cell 0 blue, weight 0.999).
    const unavailPlan = planSample(grid, 1, 0.001)!;
    const unavailSample = sampleCells(unavailPlan, [
      { value: 2.0, flags: STATUS_VALID | SUPPORT_PARCEL_CROSSING },
      { value: NaN, flags: STATUS_UNAVAILABLE | SUPPORT_OVERDEVELOPED }
    ], 'thermal-velocity');
    expect(unavailSample).toEqual({ value: 2.0, status: STATUS_VALID, support: SUPPORT_PARCEL_CROSSING, interpolated: false });

    // noLiftWeight > 0.5: 51% no-lift blue + 49% valid OD -> STATUS_NO_LIFT with cloud support 0.
    const majorityNoLift = sampleCells(planSample(grid, 1, 0.49)!, [
      { value: 0, flags: STATUS_NO_LIFT },
      { value: 2500, flags: STATUS_VALID | SUPPORT_OVERDEVELOPED }
    ], 'usable-lift-agl');
    expect(majorityNoLift).toMatchObject({ value: 0, status: STATUS_NO_LIFT, interpolated: true });
    expect(majorityNoLift.support & CLOUD_SUPPORT_MASK).toBe(0);

    // 49% no-lift blue + 51% valid OD -> STATUS_VALID with SUPPORT_OVERDEVELOPED from dominant donor.
    const majorityValid = sampleCells(planSample(grid, 1, 0.51)!, [
      { value: 0, flags: STATUS_NO_LIFT },
      { value: 2500, flags: STATUS_VALID | SUPPORT_OVERDEVELOPED }
    ], 'usable-lift-agl');
    expect(majorityValid).toMatchObject({ status: STATUS_VALID, interpolated: true });
    expect(majorityValid.support & CLOUD_SUPPORT_MASK).toBe(SUPPORT_OVERDEVELOPED);
  });
});
