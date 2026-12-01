import { describe, expect, it } from 'vitest';
import { LAYERS, setBit, validateSampleCell, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID, type CoverageMask, type Grid } from '@av/contracts';
import { omegaFromGeometricWPaS } from '@av/thermodynamics';
import { normalizedFixtureFrame } from '../../../scripts/fixtures/normalized-provider.js';
import { deriveFrame } from './frame.js';
import type { AuxField } from './inputs.js';

// 15×15 dense 0.02° latitude-longitude grid at the equator (about 2.2 km cells), noon on the solstice.
const size = 15, centre = 7 * size + 7, levels = [950, 900, 850, 800, 750];
const grid: Grid = { kind: 'regular-latlon', earthRadiusM: 6371229, width: size, height: size, lon0: 0, lat0: 0.14, dx: 0.02, dy: -0.02, wrapLongitude: false };
const metresPerCell = 0.02 * Math.PI / 180 * 6371229;
const layers = ['bl-convergence', 'bl-terrain-w', 'bl-wind-convergence'] as const;

function fixture(w: (x: number, y: number) => number = () => 0.5, wind: (x: number, y: number) => [number, number] = () => [0, 0], hour = 12) {
  const active = Uint32Array.from({ length: size * size }, (_, i) => i), frame = normalizedFixtureFrame(grid, active, '2026-06-21T00:00:00Z', hour, 1);
  const each = (f: (x: number, y: number) => number) => Float32Array.from(active, i => f(i % size, Math.floor(i / size)));
  const aux = (f: (x: number, y: number) => number): AuxField => ({ values: each(f), missing: new Uint8Array(active.length) });
  frame.precipitationMmPerHour!.fill(0);
  frame.pressureLevelsHpa = levels;
  frame.hgtM = [600, 1050, 1500, 2000, 2500].map(z => each(() => z));
  frame.tempK = [18, 14, 10, 7, 4].map(t => each(() => t + 273.15));
  frame.missing.hgt = levels.map(() => new Uint8Array(active.length));
  frame.missing.temp = levels.map(() => new Uint8Array(active.length));
  frame.auxSurface = { pblHeightM: aux(() => 1500), u10mMps: aux((x, y) => wind(x, y)[0]), v10mMps: aux((x, y) => wind(x, y)[1]) };
  frame.auxLevels = {
    spfhKgKg: levels.map(() => aux(() => 0.005)),
    uWindMps: levels.map(() => aux((x, y) => wind(x, y)[0])), vWindMps: levels.map(() => aux((x, y) => wind(x, y)[1])),
    omegaPaS: levels.map((p, j) => aux((x, y) => omegaFromGeometricWPaS(w(x, y), p, [18, 14, 10, 7, 4][j]!, 0.005)))
  };
  const mask: CoverageMask = { grid, output: new Uint8Array(Math.ceil(size * size / 8)), halo: new Uint8Array(Math.ceil(size * size / 8)), tiles: Uint8Array.of(1), maxZoom: 0 };
  for (const index of active) setBit(mask.output, index);
  return { frame, mask };
}
const derive = ({ frame, mask }: ReturnType<typeof fixture>) => deriveFrame(frame, mask, { layers: [...layers] });

describe('boundary-layer convergence', () => {
  it('recovers a uniform updraft from omega and leaves calm flat ground at zero', () => {
    const fields = derive(fixture());
    expect(fields['bl-convergence']!.flags[centre]).toBe(STATUS_VALID);
    // Calm ground has w = 0, which tapers the layer's lowest part below the 600 m level.
    expect(fields['bl-convergence']!.values[centre]).toBeGreaterThan(0.48);
    expect(fields['bl-convergence']!.values[centre]).toBeLessThan(0.5);
    expect(fields['bl-terrain-w']!.values[centre]).toBe(0);
  });

  it('measures 10 m wind convergence with the grid\'s map factors', () => {
    // u = -1e-4 s⁻¹ × east distance: convergence 1e-4 s⁻¹.
    expect(derive(fixture(undefined, x => [-1e-4 * (x - 7) * metresPerCell, 0]))['bl-wind-convergence']!.values[centre]).toBeCloseTo(1e-4, 6);
    // A uniform northerly on a latitude-longitude grid diverges as the meridians spread towards the equator.
    const lat = 45, northerly = fixture(undefined, () => [0, -10]);
    northerly.frame.grid = { ...grid, lat0: lat + 0.14 } as Grid;
    const expected = -10 * Math.tan(lat * Math.PI / 180) / 6371229;
    expect(derive(northerly)['bl-wind-convergence']!.values[centre]).toBeCloseTo(expected, 7);
  });

  it('puts terrain-following ground w into the layer and its own channel', () => {
    // 3% slope rising eastward, 5 m/s westerly: ground w 0.15 m/s.
    const fixed = fixture(() => 0, () => [5, 0]);
    fixed.frame.terrainM = Float32Array.from(fixed.frame.activeIndices, i => 100 + 0.03 * (i % size) * metresPerCell);
    const fields = derive(fixed);
    expect(fields['bl-terrain-w']!.values[centre]).toBeCloseTo(0.375 * 0.15, 3);
    expect(fields['bl-convergence']!.values[centre]).toBeGreaterThan(0);
  });

  it('smooths a one-cell spike and keeps the filter centred', () => {
    const fields = derive(fixture((x, y) => x === 7 && y === 7 ? 1 : 0));
    const peak = fields['bl-convergence']!.values[centre]!, beside = fields['bl-convergence']!.values[centre + 1]!;
    expect(peak).toBeGreaterThan(beside);
    expect(peak).toBeLessThan(0.5);
    expect(fields['bl-convergence']!.values[centre - 1]).toBeCloseTo(beside, 6);
  });

  it('marks shallow, dark, showery and edge cells not evaluated and missing depth unavailable', () => {
    const shallow = fixture(); shallow.frame.auxSurface!.pblHeightM!.values.fill(250);
    expect(derive(shallow)['bl-convergence']!.flags[centre]).toBe(STATUS_NO_LIFT);
    const stable = fixture(); stable.frame.sensibleHeatFluxWm2.fill(-5);
    expect(derive(stable)['bl-convergence']!.flags[centre]).toBe(STATUS_NO_LIFT);
    const showers = fixture(); showers.frame.precipitationMmPerHour![centre + 1] = 2;
    expect(derive(showers)['bl-convergence']!.flags[centre]).toBe(STATUS_NO_LIFT);
    // The domain edge leaves the kernel's reach whole; a thin heated strip keeps too little of it.
    const plain = derive(fixture())['bl-convergence']!;
    expect(plain.flags[0]).toBe(STATUS_VALID);
    expect(plain.flags[7]).toBe(STATUS_VALID);
    const strip = fixture(); strip.frame.sensibleHeatFluxWm2.forEach((_, i) => { if (Math.abs(i - centre) > 1) strip.frame.sensibleHeatFluxWm2[i] = -5; });
    expect(derive(strip)['bl-convergence']!.flags[centre]).toBe(STATUS_NO_LIFT);
    // Not-evaluated cells carry a finite value, as sample packs require.
    const night = derive(stable);
    const cell = new DataView(new ArrayBuffer(5));
    for (const layer of layers) night[layer]!.flags.forEach((flags, i) => {
      cell.setFloat32(0, night[layer]!.values[i]!, true); cell.setUint8(4, flags);
      validateSampleCell(cell, 0, LAYERS[layer], layer);
    });
    const missing = fixture(); missing.frame.auxSurface!.pblHeightM!.missing.fill(1);
    expect(derive(missing)['bl-convergence']!.flags[centre]).toBe(STATUS_UNAVAILABLE);
    // Unknown flux or rain is unavailable, not a stable or dry answer.
    const noFlux = fixture(); noFlux.frame.missing.sensibleHeatFlux.fill(1);
    expect(derive(noFlux)['bl-convergence']!.flags[centre]).toBe(STATUS_UNAVAILABLE);
    const noRain = fixture(); noRain.frame.missing.precipitation![centre] = 1;
    expect(derive(noRain)['bl-convergence']!.flags[centre]).toBe(STATUS_UNAVAILABLE);
  });

  it('gates on darkness whichever other layers are requested', () => {
    const night = fixture(undefined, undefined, 24);
    const alone = derive(night)['bl-convergence']!, withLift = deriveFrame(night.frame, night.mask, { layers: [...layers, 'usable-lift-agl'] })['bl-convergence']!;
    expect(alone.flags[centre]).toBe(STATUS_NO_LIFT);
    expect(withLift.flags).toEqual(alone.flags);
    expect(deriveFrame(night.frame, night.mask, { layers: [...layers], daylightOnly: false })['bl-convergence']!.flags[centre]).toBe(STATUS_VALID);
  });

  it('drops w beyond the sample encoding as a bad input', () => {
    expect(derive(fixture((x, y) => x === 7 && y === 7 ? 40 : 0.5))['bl-convergence']!.flags[centre]).toBe(STATUS_UNAVAILABLE);
  });
});
