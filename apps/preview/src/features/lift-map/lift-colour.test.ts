import { expect, it } from 'vitest';
import type { LiftMosaic } from '@av/client';
import { LIFT_COLORS, LIFT_EDGES, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { encodeLift } from '@av/contracts/wind-data';
import { planSample, sampleCells } from '@av/forecast/sampler';
import { MAP_THEMES } from '../../themes/registry';
import { HATCH_WASH, colourMosaic, colourTexel, hatchLine, sampleTexel, liftNoLiftColour, liftPicture, liftRamp, type Rgba } from './lift-colour';

/** A mosaic from rows of [msl, mslStatus, agl, aglStatus]. */
function mosaic(rows: Array<Array<[number, number, number, number]>>): LiftMosaic {
  const height = rows.length, width = rows[0]!.length, n = width * height;
  const msl = new Uint16Array(n), agl = new Uint16Array(n), mslFlags = new Uint8Array(n), aglFlags = new Uint8Array(n);
  rows.flat().forEach(([m, ms, a, as], i) => { msl[i] = ms >= STATUS_UNAVAILABLE ? 0 : encodeLift(m); agl[i] = as >= STATUS_UNAVAILABLE ? 0 : encodeLift(a); mslFlags[i] = ms; aglFlags[i] = as; });
  return { buildId: 'b', frame: 'f', stride: 1, originX: 0, originY: 0, width, height, msl, agl, mslFlags, aglFlags, bytes: n * 6, release() {} };
}
const hex = (colour: string) => [1, 3, 5].map(i => parseInt(colour.slice(i, i + 2), 16));
const colour = (m: LiftMosaic, layer: 'usable-lift-msl' | 'usable-lift-agl', x: number, y: number, ramp: Uint8Array, noLift: Rgba = [0, 0, 0, 0]) => {
  const out = new Uint8Array(4); colourTexel({ ...liftPicture(m, layer, 'classic'), noLift }, x, y, ramp, out); return [...out];
};
const at = (ramp: Uint8Array, value: number) => { const i = Math.round(value / 6700 * 1023) * 4; return [...ramp.subarray(i, i + 4)]; };

it('builds a 1024-entry ramp per theme and keeps the published bins for Classic', () => {
  for (const theme of MAP_THEMES) expect(liftRamp(theme)).toHaveLength(1024 * 4);
  const classic = liftRamp('classic');
  for (let bin = 0; bin < LIFT_COLORS.length; bin++) {
    const mid = (LIFT_EDGES[bin]! + LIFT_EDGES[bin + 1]!) / 2;
    expect(at(classic, mid).slice(0, 3)).toEqual(hex(LIFT_COLORS[bin]!));
  }
  expect(liftNoLiftColour('usable-lift-msl')).toEqual([0, 0, 0, 0]);
  expect(liftNoLiftColour('usable-lift-agl')[3]).toBe(0);
});

it('colours every status branch like the lift map shader', () => {
  const ramp = new Uint8Array(1024 * 4);
  // A ramp whose red channel is the index / 4 and which is transparent below 100 m.
  for (let i = 0; i < 1024; i++) ramp.set([i >> 2, 7, 9, i / 1023 * 6700 < 100 ? 0 : 255], i * 4);
  const v = STATUS_VALID, n = STATUS_NO_LIFT, u = STATUS_UNAVAILABLE, o = STATUS_OUTSIDE;
  const grid = mosaic([
    [[1000, v, 400, v], [2000, v, 800, v], [3000, n, 0, n], [500, v, 0, n]],
    [[1000, v, 400, v], [2000, v, 800, v], [3000, u, 0, u], [500, v, 0, n]],
    [[50, v, -20, v], [50, v, -20, v], [3000, o, 0, o], [3000, o, 0, o]]
  ]);
  // Texel centre: the texel's own value; a ramp position of 1000 / 6700 × 1023 = 152.69.
  expect(colour(grid, 'usable-lift-msl', 0.5, 0.5, ramp)).toEqual([38, 7, 9, 255]);
  // Halfway between 1000 and 2000 m: bilinear 1500 m.
  const position = 1500 / 6700 * 1023, low = Math.floor(position), red = (low >> 2) + (((low + 1) >> 2) - (low >> 2)) * (position - low);
  expect(colour(grid, 'usable-lift-msl', 1, 0.5, ramp)[0]).toBe(Math.round(red));
  // MSL no-lift is a value; AGL no-lift over half the weight takes the no-lift colour.
  expect(colour(grid, 'usable-lift-msl', 3, 0.5, ramp)[3]).toBe(255);
  expect(colour(grid, 'usable-lift-agl', 3.5, 0.5, ramp, [1, 2, 3, 200])).toEqual([1, 2, 3, 200]);
  expect(colour(grid, 'usable-lift-agl', 3.5, 0.5, ramp)).toEqual([0, 0, 0, 0]);
  // An unavailable neighbour switches to the nearest texel; a nearest gap discards.
  expect(colour(grid, 'usable-lift-msl', 1.9, 1.5, ramp)).toEqual(colour(grid, 'usable-lift-msl', 1.5, 1.5, ramp));
  expect(colour(grid, 'usable-lift-msl', 2.1, 1.5, ramp)).toEqual([0, 0, 0, 0]);
  expect(colour(grid, 'usable-lift-msl', 2.5, 2.5, ramp)).toEqual([0, 0, 0, 0]);
  // AGL at or below 0 m is clear; a transparent ramp entry is clear.
  expect(colour(grid, 'usable-lift-agl', 0.5, 2.5, ramp)).toEqual([0, 0, 0, 0]);
  expect(colour(grid, 'usable-lift-msl', 0.5, 2.5, ramp)).toEqual([0, 0, 0, 0]);
  expect(colour(grid, 'usable-lift-agl', 0.5, 0.5, ramp)).toEqual([15, 7, 9, 255]);
});

it('colours a crop of the mosaic at each pixel centre', () => {
  const ramp = liftRamp('classic'), grid = mosaic([[[1000, STATUS_VALID, 0, STATUS_VALID], [4000, STATUS_VALID, 0, STATUS_VALID]]]);
  const target = { width: 2, height: 1, data: new Uint8ClampedArray(8) } as unknown as ImageData;
  colourMosaic(liftPicture(grid, 'usable-lift-msl', 'classic'), ramp, target, { x: 0, y: 0, width: 2, height: 1 });
  expect([...target.data.subarray(0, 4)]).toEqual(colour(grid, 'usable-lift-msl', 0.5, 0.5, ramp));
  expect([...target.data.subarray(4, 8)]).toEqual(colour(grid, 'usable-lift-msl', 1.5, 0.5, ramp));
  expect(target.data[3]).toBe(255);
});

it('blends stars smoothly over rated cells only, so a hazard never lowers its neighbour', () => {
  const picture = { values: Uint16Array.of(100, 0, 200), flags: Uint8Array.of(STATUS_VALID, STATUS_NO_LIFT, STATUS_VALID), width: 3, height: 1, offset: 0, scale: 20,
    rampLow: 0, rampSpan: 100, zeroNoLift: true, hideNonPositive: false, noLift: [190, 40, 50, 150] as Rgba };
  const out = { value: 0, noLiftWeight: 0, status: 0, share: 0, hazardNearby: false };
  // A plain picture counts the hazard as zero; a star picture leaves it out.
  sampleTexel(picture, 0.9, 0.5, out);
  expect(out.value).toBeLessThan(100);
  sampleTexel({ ...picture, hazardShare: true }, 0.9, 0.5, out);
  expect(out).toMatchObject({ value: 100, noLiftWeight: expect.closeTo(0.4) });
  sampleTexel({ ...picture, hazardShare: true }, 1.1, 0.5, out);
  expect(out.noLiftWeight).toBeGreaterThan(0.5);
  // Between two rated cells the value blends, so band edges follow a smooth line.
  const rated = { ...picture, values: Uint16Array.of(100, 200), flags: Uint8Array.of(STATUS_VALID, STATUS_VALID), width: 2, hazardShare: true };
  sampleTexel(rated, 1.25, 0.5, out);
  expect(out.value).toBeCloseTo(175);
});

it('ignores a gap the blend gives no weight, so a row of texel centres still blends along the row', () => {
  const picture = { values: Uint16Array.of(100, 300, 0, 0), flags: Uint8Array.of(STATUS_VALID, STATUS_VALID, STATUS_UNAVAILABLE, STATUS_UNAVAILABLE),
    width: 2, height: 2, offset: 0, scale: 20, rampLow: 0, rampSpan: 100, zeroNoLift: true, hideNonPositive: false, noLift: [190, 40, 50, 150] as Rgba };
  const out = { value: 0, noLiftWeight: 0, status: 0, share: 0, hazardNearby: false };
  // On the first row's centres the gaps below have no weight; a little below, they take the nearest texel.
  expect(sampleTexel(picture, 1, 0.5, out)).toBe(true);
  expect(out.value).toBe(200);
  sampleTexel(picture, 1, 0.75, out);
  expect(out.value).toBe(300);
});

it('hatches hazards: lines over a coarse star cell\'s band, lines over a faint wash on a hazard cell', () => {
  const ramp = new Uint8Array(1024 * 4).fill(200), line: Rgba = [122, 31, 43, 170];
  const picture = { values: Uint16Array.of(80, 0), flags: Uint8Array.of(STATUS_VALID | (3 << 2), STATUS_NO_LIFT), width: 2, height: 1, offset: 0, scale: 20,
    rampLow: 0, rampSpan: 100, zeroNoLift: true, hideNonPositive: false, noLift: line, hazardShare: true };
  const at = (x: number, px: number, py: number) => { const out = new Uint8Array(4); colourTexel(picture, x, 0.5, ramp, out, 0, px, py); return [...out]; };
  expect(hatchLine(0, 0) && hatchLine(9, 7) && !hatchLine(3, 0) && !hatchLine(4, 2)).toBe(true);
  // Coarse cell: the band between lines, the line over it on one. Toward the hazard cell the band holds, not dimmed by it.
  expect(at(0.5, 3, 0)).toEqual([200, 200, 200, 200]);
  expect(at(0.9, 3, 0)).toEqual([200, 200, 200, 200]);
  const onLine = at(0.5, 0, 0);
  expect(onLine[1]).toBeLessThan(200);
  expect(onLine[3]).toBeGreaterThan(200);
  // Hazard cell: the line colour, at full alpha on a line and a fifth of it between.
  expect(at(1.5, 0, 0)).toEqual([...line]);
  expect(at(1.5, 3, 0)).toEqual([122, 31, 43, Math.round(170 * HATCH_WASH)]);
});

it('takes a native hazard from the nearest cell, as the point API does, and still blends the rating elsewhere', () => {
  // STAR-01: a wind-aloft hazard among 3.70, 3.15 and 3.90 stars (stored ×20), the hazard bottom left.
  const picture = { values: Uint16Array.of(74, 63, 0, 78), flags: Uint8Array.of(STATUS_VALID, STATUS_VALID, STATUS_NO_LIFT, STATUS_VALID), width: 2, height: 2, offset: 0, scale: 20,
    rampLow: 0, rampSpan: 100, zeroNoLift: true, hideNonPositive: false, noLift: [190, 40, 50, 150] as Rgba, hazardShare: true, nearestStatus: true };
  const out = { value: 0, noLiftWeight: 0, status: 0, share: 0, hazardNearby: false };
  // The hazard cell's centre and 1 % of a cell inside its edges: hazard.
  for (const [x, y] of [[0.5, 1.5], [0.99, 1.5], [0.5, 1.01], [0.99, 1.01]] as const) {
    sampleTexel(picture, x, y, out);
    expect(out.noLiftWeight).toBe(1);
  }
  // 1 % outside its edges: the neighbour's rating, blended, with the hazard nearby.
  for (const [x, y] of [[1.01, 1.5], [0.5, 0.99], [1.01, 0.99]] as const) {
    sampleTexel(picture, x, y, out);
    expect(out).toMatchObject({ noLiftWeight: 0, hazardNearby: true });
    expect(out.value / 20).toBeGreaterThan(3);
  }
  // A rated cell's centre: its own rating, no hazard nearby.
  sampleTexel(picture, 1.5, 0.5, out);
  expect(out).toMatchObject({ value: 63, noLiftWeight: 0, hazardNearby: false });
  // The weighted blend draws the hazard only past half its weight; the coarse picture keeps that rule.
  sampleTexel({ ...picture, nearestStatus: false }, 0.99, 1.01, out);
  expect(out.noLiftWeight).toBeLessThan(0.5);
});

it('samples a convergence cell next to an unevaluated one as the point API does, value and status', () => {
  // CONV-03: a 3×2 grid, +0.30 and +0.18 m/s beside one unevaluated cell (stored ×1000 over 32768), on 1° cells.
  const stored = (mps: number) => Math.round(mps * 1000) + 32768;
  const mps = [0.3, 0.18, -0.2, 0.45, 0.6, 0.05], unevaluated = 3;
  const flags = Uint8Array.from(mps, (_, i) => i === unevaluated ? STATUS_NO_LIFT : STATUS_VALID);
  const picture = { values: Uint16Array.from(mps, (v, i) => i === unevaluated ? 32768 : stored(v)), flags, width: 3, height: 2, offset: 32768, scale: 1000,
    rampLow: -1000, rampSpan: 2000, zeroNoLift: true, hideNonPositive: false, noLift: [90, 90, 90, 120] as Rgba, nearestStatus: true };
  const grid = { kind: 'regular-latlon' as const, width: 3, height: 2, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
  const cells = [...mps].map((value, i) => ({ value: i === unevaluated ? 0 : value, flags: flags[i]! }));
  const out = { value: 0, noLiftWeight: 0, status: 0, share: 0, hazardNearby: false };
  // Interior points, the cell edges between corners (lower side on the edge) and one well inside the valid quad.
  const points = [[0.2, 0.3], [0.3, 0.8], [0.5, 0.5], [0.5, 0.4], [0.4, 0.5], [0.51, 0.49], [0.9, 0.9], [1.5, 0.5], [1.2, 0.2], [1.7, 0.6], [0.5, 0], [0, 0.5]] as const;
  for (const [lon, lat] of points) {
    const plan = planSample(grid, lat, lon)!, api = sampleCells(plan, plan.contributors.map(c => cells[c.index]!), 'bl-convergence');
    expect(sampleTexel(picture, lon + 0.5, lat + 0.5, out)).toBe(true);
    if (api.status === STATUS_NO_LIFT) expect(out.noLiftWeight, `${lon},${lat}`).toBe(1);
    else {
      expect(out.noLiftWeight, `${lon},${lat}`).toBe(0);
      expect(out.value / 1000, `${lon},${lat}`).toBeCloseTo(api.value!, 3);
    }
  }
  // Away from the unevaluated cell the values still blend.
  sampleTexel(picture, 2.2, 1.2, out);
  expect(out.value / 1000).toBeCloseTo(0.18 * 0.09 - 0.2 * 0.21 + 0.6 * 0.21 + 0.05 * 0.49, 3);
  // The coarse rule (no `nearestStatus`) still blends the unevaluated cell as zero.
  // Near the +0.60 cell with the unevaluated one weighted: that cell whole, where the coarse rule (no `nearestStatus`)
  // blends the unevaluated cell as zero.
  sampleTexel(picture, 1.2, 1.2, out);
  expect(out).toMatchObject({ value: 600, noLiftWeight: 0 });
  sampleTexel({ ...picture, nearestStatus: false }, 1.2, 1.2, out);
  expect(out.noLiftWeight).toBeCloseTo(0.21, 6);
  expect(out.value / 1000).toBeCloseTo(0.3 * 0.09 + 0.18 * 0.21 + 0.6 * 0.49, 3);
});


it('clears Stone no-lift at high terrain on the GPU picture and fallback mask', async () => {
  const { remapRgbaInPlace } = await import('../raster/tile-remap-core');
  const grid = mosaic([[[2038, STATUS_NO_LIFT, 0, STATUS_NO_LIFT], [3101, STATUS_VALID, 1071, STATUS_VALID]]]);
  for (const stride of [1, 8]) {
    for (const layer of ['usable-lift-msl', 'usable-lift-agl'] as const) {
      const picture = liftPicture({ ...grid, stride }, layer, 'stone'), out = new Uint8Array(4);
      colourTexel(picture, 0.5, 0.5, liftRamp('stone'), out);
      expect([...out]).toEqual([0, 0, 0, 0]);
      colourTexel(picture, 1.5, 0.5, liftRamp('stone'), out);
      expect(out[3]).toBeGreaterThan(0);
    }
  }
  const pixels = Uint8ClampedArray.from([...hex(LIFT_COLORS[6]!), 255, ...hex(LIFT_COLORS[10]!), 255]);
  const mask = Uint8ClampedArray.from([0, 0, 0, 0, ...hex(LIFT_COLORS[3]!), 255]);
  remapRgbaInPlace(pixels, 2, 1, 'stone', mask);
  expect([...pixels.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
  expect(pixels[7]).toBeGreaterThan(0);
  const classic = new Uint8Array(4);
  colourTexel(liftPicture(grid, 'usable-lift-msl', 'classic'), 0.5, 0.5, liftRamp('classic'), classic);
  expect(classic[3]).toBe(255);
});
