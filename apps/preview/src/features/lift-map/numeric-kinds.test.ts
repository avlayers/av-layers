import { expect, it } from 'vitest';
import type { FieldMapSource, FieldMosaic, LiftMapSource } from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import { LAYER_IDS, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { FIELD_ENCODINGS } from '@av/contracts/wind-data';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import { MAP_THEMES } from '../../themes/registry';
import { colourTexel, liftRamp } from './lift-colour';
import { fieldKind, liftKind } from './numeric-kinds';

const lift = liftKind({} as LiftMapSource), fields = fieldKind({} as FieldMapSource);

/** One row of `layer` texels in m/s (null = unavailable), stored as `FIELD_ENCODINGS` says. */
function climb(values: Array<number | null>, layer: 'thermal-velocity' | 'bl-convergence' = 'thermal-velocity', stride = 1): FieldMosaic {
  const { scale, offset } = FIELD_ENCODINGS[layer]!;
  return {
    buildId: 'b', frame: 'f', layer, stride, originX: 0, originY: 0, width: values.length, height: 1, scale, offset, bytes: values.length * 3, release() {},
    values: Uint16Array.from(values, value => value === null ? 0 : Math.round(value * scale) + offset),
    flags: Uint8Array.from(values, value => value === null ? STATUS_UNAVAILABLE : STATUS_VALID)
  };
}

it('splits the layers between lift mosaics and scalar fields by record', () => {
  expect(LAYER_IDS.filter(layer => lift.draws(layer))).toEqual(['usable-lift-msl', 'usable-lift-agl']);
  // Rain has a field but no scalar record: the sky channel draws it.
  expect(LAYER_IDS.filter(layer => fields.draws(layer))).toEqual(['thermal-velocity', 'bl-convergence', 'bl-w', 'star-rating']);
  expect(lift.group('usable-lift-msl')).toBe(lift.group('usable-lift-agl'));
  expect(fields.group('thermal-velocity')).not.toBe(lift.group('usable-lift-msl'));
  const build = fixtureBuild(), grid = (kind: string) => build.manifest.surfaces.find(surface => surface.kind === kind)!.grid;
  expect(lift.grid(build)).toBe(grid('fine'));
  expect(fields.grid(build)).toBe(grid('native'));
});

it('builds a ramp per theme over the record range, clear below usable climb and strong from 0.6 m/s', () => {
  for (const theme of MAP_THEMES) {
    const ramp = fields.ramp('thermal-velocity', theme);
    expect(ramp).toHaveLength(1024 * 4);
    expect(fields.ramp('thermal-velocity', theme)).toBe(ramp);
    expect(ramp[3]).toBe(0);
    expect(ramp[1023 * 4 + 3]).toBeGreaterThan(200);
    // 0 … 5 m/s over 1024 entries: 0.2 m/s draws nothing, 0.6 m/s already reads clearly.
    expect(ramp[Math.round(0.2 / 5 * 1023) * 4 + 3]).toBe(0);
    expect(ramp[Math.round(0.6 / 5 * 1023) * 4 + 3]).toBeGreaterThan(150);
  }
  expect(lift.ramp('usable-lift-agl', 'stone')).toBe(liftRamp('stone'));
});

it('colours climb texels at their ramp position, clamping past the range and clearing gaps', () => {
  const mosaic = climb([2.5, 9, -1, null]), picture = fields.picture(mosaic, 'thermal-velocity', null), ramp = fields.ramp('thermal-velocity', 'stone');
  const colour = (x: number) => { const out = new Uint8Array(4); colourTexel(picture, x, 0.5, ramp, out); return [...out]; };
  const entry = (index: number) => [...ramp.subarray(index * 4, index * 4 + 4)];
  // 2.5 of 0 … 5 m/s sits at ramp position 511.5.
  expect(colour(0.5)).toEqual(entry(511).map((value, channel) => Math.round(value + (entry(512)[channel]! - value) * 0.5)));
  expect(colour(1.5)).toEqual(entry(1023));
  // Sinking air clamps to the clear bottom of the ramp; an unavailable texel draws nothing.
  expect(colour(2.5)).toEqual([0, 0, 0, 0]);
  expect(colour(3.5)).toEqual([0, 0, 0, 0]);
});

it('steps convergence through the swatch, scaled to the grid, with a veil and ascent only when coarse', () => {
  const lcc = (spacing: number) => ({ kind: 'lambert-conformal', dxM: spacing, dyM: spacing } as Grid);
  const ramp = fields.ramp('bl-convergence', 'stone'), out = new Uint8Array(4);
  const colour = (value: number, grid: Grid, stride = 1) => { colourTexel(fields.picture(climb([value], 'bl-convergence', stride), 'bl-convergence', grid), 0.5, 0.5, ramp, out); return [...out]; };
  // ±0.1 m/s is clear on a 3 km grid; 0.2 m/s is the swatch's pale rose, 0.6 its mid rose, -0.4 its deep blue sink.
  expect(colour(0.05, lcc(3000))[3]).toBe(0);
  expect(colour(0.2, lcc(3000))).toEqual([0xf6, 0xc9, 0xcf, 190]);
  expect(colour(0.6, lcc(3000))).toEqual([0xea, 0x7a, 0x8b, 220]);
  expect(colour(-0.4, lcc(3000))).toEqual([0x2f, 0x5d, 0xa8, 150]);
  // A 1 km grid shares the 3 km scale; a 7 km grid's clear band is ±0.1 × 0.5 / 1.46 ≈ ±0.034 m/s.
  expect(colour(0.15, lcc(1000))[3]).toBe(190);
  expect(colour(0.05, lcc(7000))[3]).toBe(190);
  // Zoomed out, sink draws nothing.
  expect(colour(-0.4, lcc(3000), 2)[3]).toBe(0);
  const picture = fields.picture(climb([0.3], 'bl-convergence'), 'bl-convergence', lcc(3000));
  expect(picture.zeroNoLift).toBe(true);
  expect(picture.noLift[3]).toBeGreaterThan(0);
});
