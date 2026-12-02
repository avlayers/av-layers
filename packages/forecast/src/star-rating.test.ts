import { describe, expect, it } from 'vitest';
import { setBit, sparseCoverageFromDense, sparseCoverageLookup, STATUS_NO_LIFT, STATUS_VALID, type CoverageMask, type Grid } from '@av/contracts';
import { decodeStarReason, STAR_FLAG_STORM, type StarModel } from '@av/soaring';
import { normalizedFixtureFrame } from '../../../scripts/fixtures/normalized-provider.js';
import { deriveFrame } from './frame.js';
import { starRatingModel } from './star-rating.js';
import type { AuxField } from './inputs.js';

const PARAMETERISED: StarModel = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0 };

/** One row of six cells 0.1° (about 11 km) apart near the equator, at noon or night. */
function row(hour = 12) {
  const grid: Grid = { kind: 'regular-latlon', earthRadiusM: 6371229, width: 6, height: 1, lon0: 0, lat0: 0.05, dx: 0.1, dy: -0.1, wrapLongitude: false };
  const active = Uint32Array.of(0, 1, 2, 3, 4, 5), frame = normalizedFixtureFrame(grid, active, '2026-06-21T00:00:00Z', hour, 1);
  const aux = (value: number): AuxField => ({ values: new Float32Array(active.length).fill(value), missing: new Uint8Array(active.length) });
  const mask: CoverageMask = { grid, output: new Uint8Array(1), halo: new Uint8Array(1), tiles: Uint8Array.of(1), maxZoom: 0 };
  for (const index of active) setBit(mask.output, index);
  const coverage = sparseCoverageFromDense({ ...grid, gridHash: 'a'.repeat(64), output: mask.output, halo: mask.halo });
  frame.precipitationMmPerHour!.fill(0);
  frame.auxSurface = { u10mMps: aux(2), v10mMps: aux(0), gust10mMps: aux(4), pblHeightM: aux(800), capeJkg: aux(600), cloudLowPct: aux(0) };
  frame.auxLevels = { rhPercent: [50, 50, 50].map(aux), uWindMps: [3, 3, 3].map(aux), vWindMps: [0, 0, 0].map(aux) };
  const derive = (model: StarModel = PARAMETERISED) => {
    const fields = deriveFrame(frame, mask, { layers: ['star-rating', 'star-rating-reason'], nativeCoverage: coverage, starModel: model });
    return active.map(index => sparseCoverageLookup(coverage, index, 0)!.offset).reduce<{ status: number; stars: number; reason: ReturnType<typeof decodeStarReason> }[]>((cells, slot) => [...cells, {
      status: fields['star-rating']!.flags[slot]!, stars: fields['star-rating']!.values[slot]!, reason: decodeStarReason(fields['star-rating-reason']!.values[slot]!)
    }], []);
  };
  return { frame, derive };
}

describe('star rating pass', () => {
  it('rates daytime cells and marks night without hazards', () => {
    const day = row().derive();
    for (const cell of day) expect(cell.status).toBe(STATUS_VALID);
    const night = row(3);
    night.frame.precipitationMmPerHour![0] = 5;
    for (const cell of night.derive()) expect(cell).toMatchObject({ status: STATUS_VALID, stars: 0, reason: { factor: 'night' } });
  });

  it('dilates showers within 15 km and rings them to 30 km', () => {
    const { frame, derive } = row();
    frame.precipitationMmPerHour![0] = 0.6;
    const cells = derive();
    expect(cells[0]).toMatchObject({ status: STATUS_NO_LIFT, reason: { factor: 'showers' } });
    expect(cells[1]).toMatchObject({ status: STATUS_NO_LIFT, reason: { factor: 'storm-nearby' } });
    expect(cells[2]!.status).toBe(STATUS_VALID);
    expect(cells[2]!.stars).toBeLessThanOrEqual(1);
    expect(cells[2]!.reason.flags & STAR_FLAG_STORM).toBe(STAR_FLAG_STORM);
    expect(cells[3]!.reason.flags & STAR_FLAG_STORM).toBe(0);
  });

  it('takes the wettest adjacent cell on convection-resolving grids only', () => {
    const { frame, derive } = row();
    frame.precipitationMmPerHour![1] = 1.2;
    frame.auxSurface!.capeJkg!.values.fill(0);
    expect(derive()[0]!.reason.factor).not.toBe('rain');
    expect(derive({ ...PARAMETERISED, convectionResolving: true })[0]).toMatchObject({ status: STATUS_NO_LIFT, reason: { factor: 'rain' } });
  });

  it('derives the model from grid spacing, CAPE parcel and gust statistic', () => {
    const product = { modelId: 'icon', grid: { kind: 'regular-latlon', earthRadiusM: 6371229, width: 10, height: 10, lon0: 0, lat0: 0, dx: 0.125, dy: -0.125, wrapLongitude: false } as Grid,
      intervalHours: 1, intervalChange: { fromHour: 78, hours: 3 }, upstream: { auxSurface: { gust10mMps: { statistic: 2 } } } };
    expect(starRatingModel(product, 12)).toEqual({ convectionResolving: false, climbScale: 1, capeFactor: 1.5, gustWindowH: 1 });
    expect(starRatingModel(product, 90).gustWindowH).toBe(3);
    expect(starRatingModel({ ...product, modelId: 'gfs', upstream: {} }, 12)).toMatchObject({ capeFactor: 1, gustWindowH: 0 });
  });
});
