import { describe, expect, it } from 'vitest';
import { LAYERS, setBit, validateSampleCell, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID, type CoverageMask, type Grid } from '@av/contracts';
import { omegaFromGeometricWPaS } from '@av/thermodynamics';
import { normalizedFixtureFrame } from '../../../scripts/fixtures/normalized-provider.js';
import { deriveFrame } from './frame.js';
import type { AuxField } from './inputs.js';

// 15×15 dense 0.02° latitude-longitude grid at the equator (about 2.2 km cells), noon on the solstice.
const size = 15, centre = 7 * size + 7;
// The shallow profile ends below the window above the boundary layer; the deep one spans it.
const SHALLOW = { hpa: [950, 900, 850, 800, 750], z: [600, 1050, 1500, 2000, 2500], t: [18, 14, 10, 7, 4] };
const DEEP = { hpa: [...SHALLOW.hpa, 700, 650, 600], z: [...SHALLOW.z, 3000, 3600, 4200], t: [...SHALLOW.t, 1, -3, -7] };
const grid: Grid = { kind: 'regular-latlon', earthRadiusM: 6371229, width: size, height: size, lon0: 0, lat0: 0.14, dx: 0.02, dy: -0.02, wrapLongitude: false };
const metresPerCell = 0.02 * Math.PI / 180 * 6371229;
const layers = ['bl-convergence', 'bl-terrain-w', 'bl-wind-convergence'] as const;

/** `w` and `wind` may vary by level height `z` (m MSL); the 10 m wind is `wind` without one. */
function fixture(w: (x: number, y: number, z: number) => number = () => 0.5, wind: (x: number, y: number, z?: number) => [number, number] = () => [0, 0], hour = 12, profile = SHALLOW) {
  const levels = profile.hpa;
  const active = Uint32Array.from({ length: size * size }, (_, i) => i), frame = normalizedFixtureFrame(grid, active, '2026-06-21T00:00:00Z', hour, 1);
  const each = (f: (x: number, y: number) => number) => Float32Array.from(active, i => f(i % size, Math.floor(i / size)));
  const aux = (f: (x: number, y: number) => number): AuxField => ({ values: each(f), missing: new Uint8Array(active.length) });
  frame.precipitationMmPerHour!.fill(0);
  frame.pressureLevelsHpa = levels;
  frame.hgtM = profile.z.map(z => each(() => z));
  frame.tempK = profile.t.map(t => each(() => t + 273.15));
  frame.missing.hgt = levels.map(() => new Uint8Array(active.length));
  frame.missing.temp = levels.map(() => new Uint8Array(active.length));
  frame.auxSurface = { pblHeightM: aux(() => 1500), u10mMps: aux((x, y) => wind(x, y)[0]), v10mMps: aux((x, y) => wind(x, y)[1]) };
  frame.auxLevels = {
    spfhKgKg: levels.map(() => aux(() => 0.005)),
    uWindMps: levels.map((_, j) => aux((x, y) => wind(x, y, profile.z[j])[0])), vWindMps: levels.map((_, j) => aux((x, y) => wind(x, y, profile.z[j])[1])),
    omegaPaS: levels.map((p, j) => aux((x, y) => omegaFromGeometricWPaS(w(x, y, profile.z[j]!), p, profile.t[j]!, 0.005)))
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

  // A slope of `grade` rising eastward; the cell is wider than the decay floor, so flow over it decays over one cell.
  const slope = (grade: number) => (x: number) => 100 + grade * (x + (grade < 0 ? -14 : 0)) * metresPerCell;
  const onSlope = (grade: number, w: (x: number, y: number, z: number) => number, wind: (x: number, y: number, z?: number) => [number, number]) => {
    const fixed = fixture(w, wind);
    fixed.frame.terrainM = Float32Array.from(fixed.frame.activeIndices, i => slope(grade)(i % size));
    return derive(fixed);
  };

  it('removes air that follows the slope and reports it as the terrain part', () => {
    // 3% slope, 5 m/s westerly at every level: the model's air rises at 0.15 m/s near the ground and decays above.
    const terrain = slope(0.03), forced = (x: number, _y: number, z: number) => 0.15 * Math.exp(-(z - terrain(x)) / metresPerCell);
    const fields = onSlope(0.03, forced, () => [5, 0]);
    expect(Math.abs(fields['bl-convergence']!.values[centre]!)).toBeLessThan(0.01);
    expect(fields['bl-terrain-w']!.values[centre]).toBeGreaterThan(0.05);
    // An updraft on top of the slope flow survives it whole.
    const line = onSlope(0.03, (x, y, z) => forced(x, y, z) + 0.4, () => [5, 0]);
    expect(line['bl-convergence']!.values[centre]).toBeCloseTo(0.4, 1);
  });

  it('never turns flow that leaves a lee slope into lift', () => {
    // Wind aloft crosses a falling slope over calm ground while the model's air stays level.
    const fields = onSlope(-0.03, () => 0, (_x, _y, z) => z === undefined ? [0, 0] : [10, 0]);
    expect(fields['bl-convergence']!.values[centre]).toBe(0);
    expect(fields['bl-terrain-w']!.values[centre]).toBe(0);
    // Sink weaker than the slope flow predicts is all terrain; sink on a windward slope is none of it.
    const lee = onSlope(-0.03, () => -0.05, () => [10, 0]);
    expect(lee['bl-convergence']!.values[centre]).toBe(0);
    expect(lee['bl-terrain-w']!.values[centre]).toBeCloseTo(-0.05, 2);
    expect(onSlope(0.03, () => -0.2, () => [10, 0])['bl-convergence']!.values[centre]).toBeCloseTo(-0.2, 2);
  });

  it('removes motion that continues above the boundary layer and keeps motion confined to it', () => {
    const deep = (w: (z: number) => number) => derive(fixture((_x, _y, z) => w(z), undefined, 12, DEEP));
    // The boundary layer tops out at 1500 m AGL; the window above it spans 2500–4000 m.
    const wave = deep(() => 0.5);
    expect(wave['bl-convergence']!.values[centre]).toBe(0);
    expect(wave['bl-terrain-w']!.values[centre]).toBeGreaterThan(0.48);
    expect(deep(z => z >= 2500 ? 0 : 0.5)['bl-convergence']!.values[centre]).toBeGreaterThan(0.48);
    expect(deep(z => z >= 2500 ? -0.3 : 0.5)['bl-convergence']!.values[centre]).toBeGreaterThan(0.48);
    const partial = deep(z => z >= 2500 ? 0.2 : 0.5)['bl-convergence']!.values[centre]!;
    expect(partial).toBeGreaterThan(0.25);
    expect(partial).toBeLessThan(0.35);
    // A profile that ends inside the window removes nothing, and neither does a grid too coarse to resolve a wave.
    expect(derive(fixture())['bl-convergence']!.values[centre]).toBeGreaterThan(0.48);
    const coarse = fixture(() => 0.5, undefined, 12, DEEP), wide = { ...grid, lat0: 0.7, dx: 0.1, dy: -0.1 } as Grid;
    coarse.frame.grid = wide; coarse.mask.grid = wide;
    expect(derive(coarse)['bl-convergence']!.values[centre]).toBeGreaterThan(0.48);
  });

  it('is unavailable without level winds', () => {
    const calm = fixture(); calm.frame.auxLevels!.uWindMps!.forEach(level => level!.missing.fill(1));
    const fields = derive(calm);
    expect(fields['bl-convergence']!.flags[centre]).toBe(STATUS_UNAVAILABLE);
    expect(fields['bl-terrain-w']!.flags[centre]).toBe(STATUS_UNAVAILABLE);
    expect(fields['bl-wind-convergence']!.flags[centre]).toBe(STATUS_VALID);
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
