import { expect, it } from 'vitest';
import type { FieldMapSource, FieldMosaic, LiftMapSource } from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import { LAYER_IDS, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { thermalVelocityForNetClimb } from '@av/contracts/units';
import { FIELD_ENCODINGS } from '@av/contracts/wind-data';
import { fixtureBuild } from '~tests/forecast-fixture';
import { MAP_THEMES } from '../../themes/registry';
import { colourTexel, liftRamp } from './lift-colour';
import { fieldKind, liftKind } from './numeric-kinds';

const lift = liftKind({} as LiftMapSource), fields = fieldKind({} as FieldMapSource);

/** One row of `layer` texels in m/s (null = unavailable), stored as `FIELD_ENCODINGS` says. */
function climb(values: Array<number | null>, layer: 'thermal-velocity' | 'bl-convergence' | 'star-rating' = 'thermal-velocity', stride = 1): FieldMosaic {
  const { scale, offset } = FIELD_ENCODINGS[layer]!;
  return {
    buildId: 'b', frame: 'f', layer, stride, originX: 0, originY: 0, width: values.length, height: 1, scale, offset, bytes: values.length * 3, release() {},
    values: Uint16Array.from(values, value => value === null ? 0 : Math.round(value * scale) + offset),
    flags: Uint8Array.from(values, value => value === null ? STATUS_UNAVAILABLE : STATUS_VALID)
  };
}

it('splits the layers between lift mosaics and scalar fields by record', () => {
  expect(LAYER_IDS.filter(layer => lift.draws(layer))).toEqual(['usable-lift-msl', 'usable-lift-agl']);
  // Rain and low cloud have fields in map-data, drawn by the sky channel rather than as their own Fields.
  expect(LAYER_IDS.filter(layer => fields.draws(layer))).toEqual(['thermal-velocity', 'surface-lcl-msl', 'cape-jkg', 'cloud-cover-total', 'bl-convergence', 'bl-w', 'star-rating', 'visibility']);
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
  // w* stored to 0.01 m/s; this one sits exactly on net 2.5 m/s.
  const mosaic = climb([thermalVelocityForNetClimb(2.5), 9, -1, null]), picture = fields.picture(mosaic, 'thermal-velocity', null, 'stone'), ramp = fields.ramp('thermal-velocity', 'stone');
  const colour = (x: number) => { const out = new Uint8Array(4); colourTexel(picture, x, 0.5, ramp, out); return [...out]; };
  const entry = (index: number) => [...ramp.subarray(index * 4, index * 4 + 4)];
  // Net 2.5 of 0 … 5 m/s sits at ramp position 511.5, give or take the stored rounding.
  const position = ((mosaic.values[0]! - mosaic.offset) / mosaic.scale - thermalVelocityForNetClimb(0)) / (thermalVelocityForNetClimb(5) - thermalVelocityForNetClimb(0)) * 1023;
  const low = Math.floor(position), t = position - low;
  expect(colour(0.5)).toEqual(entry(low).map((value, channel) => Math.round(value + (entry(low + 1)[channel]! - value) * t)));
  expect(colour(1.5)).toEqual(entry(1023));
  // Sinking air clamps to the clear bottom of the ramp; an unavailable texel draws nothing.
  expect(colour(2.5)).toEqual([0, 0, 0, 0]);
  expect(colour(3.5)).toEqual([0, 0, 0, 0]);
});

it('steps convergence through the swatch, scaled to the grid, with a veil and ascent only when coarse', () => {
  const lcc = (spacing: number) => ({ kind: 'lambert-conformal', dxM: spacing, dyM: spacing } as Grid);
  const ramp = fields.ramp('bl-convergence', 'stone'), out = new Uint8Array(4);
  const colour = (value: number, grid: Grid, stride = 1) => { colourTexel(fields.picture(climb([value], 'bl-convergence', stride), 'bl-convergence', grid, 'stone'), 0.5, 0.5, ramp, out); return [...out]; };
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
  const picture = fields.picture(climb([0.3], 'bl-convergence'), 'bl-convergence', lcc(3000), 'stone');
  expect(picture.zeroNoLift).toBe(true);
  expect(picture.noLift[3]).toBeGreaterThan(0);
  // Native detail takes an unevaluated cell's status from the nearest cell, as the point API does; coarse levels blend.
  expect(picture.nearestStatus).toBe(true);
  expect(fields.picture(climb([0.3], 'bl-convergence', 2), 'bl-convergence', lcc(3000), 'stone').nearestStatus).toBe(false);
  expect(fields.picture({ ...climb([0.3], 'bl-convergence'), layer: 'bl-w' } as FieldMosaic, 'bl-w', lcc(3000), 'stone').nearestStatus).toBe(true);
  expect(fields.picture(climb([0.3]), 'thermal-velocity', lcc(3000), 'stone').nearestStatus).toBe(false);
});

it('draws stars stronger with each star in every theme, and the hazard veil hatched', () => {
  const lin = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const f = (t: number) => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const lab = ([r, g, b]: readonly number[]) => {
    const [R, G, B] = [lin(r!), lin(g!), lin(b!)], x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), y = f(0.2126 * R + 0.7152 * G + 0.0722 * B), z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  };
  for (const theme of MAP_THEMES) {
    const ramp = fields.ramp('star-rating', theme), land = theme === 'slate' ? [44, 50, 58] : [224, 226, 222];
    // Each whole star's band, blended over land.
    const bands = [1, 2, 3, 4, 5].map(stars => {
      const i = Math.round(stars / 5 * 1023) * 4, a = ramp[i + 3]! / 255;
      return { alpha: ramp[i + 3]!, lab: lab([0, 1, 2].map(k => ramp[i + k]! * a + land[k]! * (1 - a))) };
    });
    const contrast = bands.map(band => Math.hypot(...band.lab.map((v, k) => v - lab(land)[k]!)));
    expect(ramp[Math.round(0.4 / 5 * 1023) * 4 + 3]).toBe(0);
    for (let i = 1; i < 5; i++) {
      expect(bands[i]!.alpha).toBeGreaterThan(bands[i - 1]!.alpha);
      expect(contrast[i]).toBeGreaterThan(contrast[i - 1]!);
      expect(Math.hypot(...bands[i]!.lab.map((v, k) => v - bands[i - 1]!.lab[k]!))).toBeGreaterThanOrEqual(15);
    }
    const picture = fields.picture(climb([3], 'star-rating'), 'star-rating', null, theme);
    expect(picture).toMatchObject({ zeroNoLift: true, hazardShare: true, nearestStatus: true });
    // Coarse levels keep the weighted hazard rule.
    expect(fields.picture(climb([3], 'star-rating', 2), 'star-rating', null, theme).nearestStatus).toBe(false);
  }
});

it('unpacks low-byte mean cloud cover from packed cover mosaics and ramps monotonically over land in every theme', () => {
  const packed: FieldMosaic = {
    buildId: 'b', frame: 'f', layer: 'cloud-cover-total', stride: 2, originX: 0, originY: 0, width: 4, height: 1,
    scale: 1, offset: 0, bytes: 12, release() {},
    // Low byte = mean %, high byte = peak % (must not leak into GPU scalar values); cell 3 has <50% valid share (10/63) -> masked outside.
    values: Uint16Array.from([5 | (45 << 8), 50 | (95 << 8), 100 | (100 << 8), 90 | (90 << 8)]),
    flags: Uint8Array.from([STATUS_VALID | (63 << 2), STATUS_VALID | (63 << 2), STATUS_VALID | (63 << 2), STATUS_VALID | (10 << 2)])
  };
  for (const theme of MAP_THEMES) {
    const picture = fields.picture(packed, 'cloud-cover-total', null, theme);
    expect([...picture.values]).toEqual([5, 50, 100, 0]);
    expect(packed.values[0]).toBe(5 | (45 << 8));
    const ramp = fields.ramp('cloud-cover-total', theme), out = new Uint8Array(4);
    colourTexel(picture, 0.5, 0.5, ramp, out);
    expect(out[3]).toBe(0);
    colourTexel(picture, 1.5, 0.5, ramp, out);
    expect(out[3]).toBeGreaterThan(105);
    expect(out[3]).toBeLessThan(150);
    colourTexel(picture, 2.5, 0.5, ramp, out);
    expect(out[3]).toBeGreaterThan(180);
    colourTexel(picture, 3.5, 0.5, ramp, out);
    expect(out[3]).toBe(0);
  }
});

it('preserves inside-domain STATUS_UNAVAILABLE on cover mosaics while masking genuine low-share edges to STATUS_OUTSIDE', () => {
  const packed: FieldMosaic = {
    buildId: 'b', frame: 'f', layer: 'cloud-cover-total', stride: 2, originX: 0, originY: 0, width: 4, height: 1,
    scale: 1, offset: 0, bytes: 12, release() {},
    values: Uint16Array.from([0, 60 | (80 << 8), 70 | (70 << 8), 0]),
    flags: Uint8Array.from([STATUS_UNAVAILABLE, STATUS_VALID | (32 << 2), STATUS_VALID | (16 << 2), STATUS_OUTSIDE])
  };
  const picture = fields.picture(packed, 'cloud-cover-total', null, 'stone');
  expect([...picture.flags]).toEqual([STATUS_UNAVAILABLE, STATUS_VALID | (32 << 2), STATUS_OUTSIDE, STATUS_OUTSIDE]);
  expect([...picture.values]).toEqual([0, 60, 0, 0]);
});
