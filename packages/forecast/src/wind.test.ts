import { describe, expect, it } from 'vitest';
import { STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { planSample } from '@av/contracts/sample-reduction';
import { decodePackedWindChunk, encodeWindColumns, samplePackedWindColumns, type WindColumn } from '@av/records/wind';
import type { ModelLevelFrame } from './inputs.js';
import { normalizedWindColumn } from './wind.js';

const plan = planSample({ kind: 'regular-latlon', width: 2, height: 2, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false }, 0.5, 0.5)!;

function nearSurfaceFrame(): ModelLevelFrame {
  const values = (value: number) => Float32Array.of(value), missing = () => Uint8Array.of(0);
  const field = (value: number) => ({ values: values(value), missing: missing() });
  const time = '2026-11-13T09:00:00Z', window = { start: time, end: time };
  return {
    cycle: time, hour: 0, validAt: time, capturedAt: time,
    grid: { kind: 'regular-latlon', width: 1, height: 1, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false },
    activeIndices: Uint32Array.of(0), terrainM: values(1000), surfacePressurePa: values(100000),
    temp2mK: values(290), specificHumidity2mKgKg: values(0.01), sensibleHeatFluxWm2: values(100), latentHeatFluxWm2: values(100),
    hgtM: [1024, 1100, 1300].map(values), pressurePa: [99000, 97000, 94000].map(values), tempK: [289, 288, 286].map(values),
    auxSurface: { u10mMps: field(2), v10mMps: field(4) },
    auxLevels: { uWindMps: [16, 30, 50].map(field), vWindMps: [18, 32, 52].map(field) },
    missing: { terrain: missing(), surfacePressure: missing(), temp2m: missing(), humidity2m: missing(), sensibleHeatFlux: missing(), latentHeatFlux: missing(),
      hgt: Array.from({ length: 3 }, missing), pressure: Array.from({ length: 3 }, missing), temp: Array.from({ length: 3 }, missing) },
    intervals: { profileTime: time, fluxWindow: window, fluxSourceWindow: window, usedCompanion: false }, receipt: {}
  };
}

/** What a reader gets back at a height once the column is packed. */
const packedWind = (column: WindColumn, height: number | 'surface') =>
  samplePackedWindColumns({ ...plan, contributors: [{ ...plan.contributors[0], weight: 1 }] }, [decodePackedWindChunk(encodeWindColumns([column]))], [0], height);

describe('wind column of a frame', () => {
  it('brackets 20 m AGL between paired 10 m wind and the first model level', () => {
    const frame = nearSurfaceFrame(), normalized = normalizedWindColumn(frame, 0);
    expect(normalized.levels).toHaveLength(frame.hgtM.length + 1);
    expect(normalized.levels[0]).toEqual({ height: 1010, wind: { u: 2, v: 4 } });
    expect(packedWind(normalized, 1020)).toMatchObject({ u: 12, v: 14, status: STATUS_VALID });
    expect(packedWind(normalized, 1009)).toMatchObject({ u: null, v: null, status: STATUS_UNAVAILABLE });
    expect(packedWind(normalized, 'surface')).toMatchObject({ u: 2, v: 4, status: STATUS_VALID });
  });

  it.each(['pressure', 'height'] as const)('places the anchor after native levels proved below ground by %s', proof => {
    const frame = nearSurfaceFrame();
    frame.hgtM[0][0] = proof === 'height' ? 990 : NaN;
    frame.missing.hgt[0][0] = proof === 'height' ? 0 : 1;
    frame.pressurePa[0][0] = proof === 'pressure' ? 101000 : NaN;
    frame.missing.pressure[0][0] = proof === 'pressure' ? 0 : 1;
    const normalized = normalizedWindColumn(frame, 0);
    expect([normalized.levels[0], normalized.levels[1], normalized.levels[2]?.height]).toEqual([null, { height: 1010, wind: { u: 2, v: 4 } }, 1100]);
  });

  it.each(['surface-u', 'surface-v', 'terrain', 'ground-pressure', 'first-u', 'first-v', 'first-height', 'first-pressure'] as const)('keeps the near-surface interval unavailable with missing %s', field => {
    const frame = nearSurfaceFrame();
    if (field === 'surface-u') frame.auxSurface!.u10mMps!.missing[0] = 1;
    if (field === 'surface-v') frame.auxSurface!.v10mMps!.missing[0] = 1;
    if (field === 'terrain') frame.missing.terrain[0] = 1;
    if (field === 'ground-pressure') frame.missing.surfacePressure[0] = 1;
    if (field === 'first-u') frame.auxLevels!.uWindMps![0]!.missing[0] = 1;
    if (field === 'first-v') frame.auxLevels!.vWindMps![0]!.missing[0] = 1;
    if (field === 'first-height') frame.missing.hgt[0][0] = 1;
    if (field === 'first-pressure') frame.missing.pressure[0][0] = 1;
    const normalized = normalizedWindColumn(frame, 0);
    expect(normalized.levels[0]).toBeNull();
    expect(packedWind(normalized, 1020)).toMatchObject({ u: null, v: null, status: STATUS_UNAVAILABLE });
  });

  it('preserves missing interior intervals and native levels below 10 m', () => {
    const frame = nearSurfaceFrame();
    frame.auxLevels!.uWindMps![1]!.missing[0] = 1;
    const normalized = normalizedWindColumn(frame, 0);
    expect([normalized.levels[0]?.height, normalized.levels[2], packedWind(normalized, 1200).u]).toEqual([1010, null, null]);
    frame.hgtM[0][0] = 1005;
    const low = normalizedWindColumn(frame, 0);
    expect([low.levels[0], low.levels[1]?.height]).toEqual([null, 1005]);
    expect(() => encodeWindColumns([low])).not.toThrow();

    // Non-hydrostatic height reversal becomes a missing interior interval instead of crashing encodeWindColumns
    const reversed = nearSurfaceFrame();
    [1120, 1100, 1300].forEach((height, level) => { reversed.hgtM[level]![0] = height; });
    const normalizedRev = normalizedWindColumn(reversed, 0);
    expect([normalizedRev.levels[1]?.height, normalizedRev.levels[2], normalizedRev.levels[3]?.height]).toEqual([1120, null, 1300]);
    expect(() => encodeWindColumns([normalizedRev])).not.toThrow();
  });
});
