/**
 * Browser check for the numeric map layer: draws synthetic lift, climb, star, convergence and cloud base mosaics that cover
 * every status branch and compares the read-back pixels with the CPU colouriser. Run by
 * scripts/lift-map-smoke.ts; not part of the app bundle.
 */
import { Deck, MapView } from '@deck.gl/core';
import type { FieldMapSource, FieldMosaic, LiftLayer, LiftMosaic } from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import { STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { CLOUD_HILLS, CLOUD_LAND, CLOUD_MAYBE, CLOUD_SPREADS, CLOUD_TIER_SHIFT, FIELD_ENCODINGS, STAR_CAUSE_SHIFT, STAR_STORM, STAR_HAZARD_SHIFT, encodeLift } from '@av/contracts/wind-data';
import { colourTexel, liftPicture, liftRamp, type NumericPicture, type Rgba } from './src/features/lift-map/lift-colour';
import { LiftMapLayer } from './src/features/lift-map/lift-map-layer';
import { fieldKind } from './src/features/lift-map/numeric-kinds';
import type { MapTheme } from './src/themes/registry';

// ±3 per channel: the CPU rule rounds once, the GPU rounds the ramp texel and again on output.
const SIZE = 64, CANVAS = 512, TOLERANCE = 3;
const grid = { kind: 'regular-latlon' as const, width: 256, height: 256, lon0: 0, lat0: -8, dx: 0.25, dy: 0.25, earthRadiusM: 6371000, wrapLongitude: false } satisfies Grid;

/** 8 × 8-texel blocks: mostly valid gradients, with no-lift, unavailable, outside and negative-AGL blocks. */
function syntheticMosaic(): LiftMosaic {
  const n = SIZE * SIZE, msl = new Uint16Array(n), agl = new Uint16Array(n), mslFlags = new Uint8Array(n), aglFlags = new Uint8Array(n);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const i = y * SIZE + x, block = ((y >> 3) * 8 + (x >> 3)) % 7;
    const status = block === 2 ? STATUS_NO_LIFT : block === 4 ? STATUS_UNAVAILABLE : block === 5 ? STATUS_OUTSIDE : STATUS_VALID;
    const mslValue = 300 + x * 80 + y * 15, aglValue = block === 6 ? -50 - x : (x - 6) * 70 + y * 5;
    mslFlags[i] = status; aglFlags[i] = status;
    msl[i] = status >= STATUS_UNAVAILABLE ? 0 : encodeLift(mslValue);
    agl[i] = status >= STATUS_UNAVAILABLE ? 0 : status === STATUS_NO_LIFT ? encodeLift(0) : encodeLift(aglValue);
  }
  return { buildId: 'check', frame: 'f', stride: 1, originX: 40, originY: 20, width: SIZE, height: SIZE, msl, agl, mslFlags, aglFlags, bytes: n * 6, release() {} };
}

/** Climb strength from −1 to 6 m/s, past both ends of the 0 … 5 m/s ramp, with unavailable and outside blocks. */
function syntheticField(): FieldMosaic {
  const n = SIZE * SIZE, { scale, offset } = FIELD_ENCODINGS['thermal-velocity']!, values = new Uint16Array(n), flags = new Uint8Array(n);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const i = y * SIZE + x, block = ((y >> 3) * 8 + (x >> 3)) % 7;
    flags[i] = block === 4 ? STATUS_UNAVAILABLE : block === 5 ? STATUS_OUTSIDE : STATUS_VALID;
    values[i] = flags[i] >= STATUS_UNAVAILABLE ? 0 : Math.round((-1 + x * 0.1 + y * 0.01) * scale) + offset;
  }
  return { buildId: 'check', frame: 'f', layer: 'thermal-velocity', stride: 1, originX: 40, originY: 20, width: SIZE, height: SIZE, scale, offset, values, flags, bytes: n * 3, release() {} };
}

/** Stars from 0 to 5 in steps, blended over rated cells, with hazard, hazard-share, unavailable and outside blocks. */
function syntheticStars(): FieldMosaic {
  const n = SIZE * SIZE, { scale, offset } = FIELD_ENCODINGS['star-rating']!, values = new Uint16Array(n), flags = new Uint8Array(n);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const i = y * SIZE + x, block = ((y >> 3) * 8 + (x >> 3)) % 7;
    flags[i] = block === 2 ? STATUS_NO_LIFT : block === 4 ? STATUS_UNAVAILABLE : block === 5 ? STATUS_OUTSIDE : STATUS_VALID;
    values[i] = flags[i] === STATUS_VALID ? Math.round(((x * 7 + y * 3) % 21) * 0.25 * scale) + offset : offset;
    if (block === 3) flags[i] |= (STAR_STORM << STAR_CAUSE_SHIFT) | (1 << STAR_HAZARD_SHIFT);
    if (block === 6) flags[i] |= ((x + y) % 16) << STAR_HAZARD_SHIFT;
  }
  return { buildId: 'check', frame: 'f', layer: 'star-rating', stride: 1, originX: 40, originY: 20, width: SIZE, height: SIZE, scale, offset, values, flags, bytes: n * 3, release() {} };
}

/** Convergence from −1 to +1.2 m/s, with no-lift (not evaluated) blocks, scattered no-lift cells, unavailable and outside blocks. */
function syntheticConvergence(stride: number): FieldMosaic {
  const n = SIZE * SIZE, { scale, offset } = FIELD_ENCODINGS['bl-convergence']!, values = new Uint16Array(n), flags = new Uint8Array(n);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const i = y * SIZE + x, block = ((y >> 3) * 8 + (x >> 3)) % 7;
    flags[i] = block === 2 || (block === 6 && (x * 2 + y) % 5 === 0) ? STATUS_NO_LIFT : block === 4 ? STATUS_UNAVAILABLE : block === 5 ? STATUS_OUTSIDE : STATUS_VALID;
    values[i] = flags[i] === STATUS_VALID ? Math.round((-1 + x * 0.03 + y * 0.005) * scale) + offset : offset;
  }
  return { buildId: 'check', frame: 'f', layer: 'bl-convergence', stride, originX: 40, originY: 20, width: SIZE, height: SIZE, scale, offset, values, flags, bytes: n * 3, release() {} };
}

/** Cloud base: blue, maybe, cumulus and spreads-out cells in irregular patches with bases 500–4,500 m, lone maybe cells, hilltops on a coast, sea, unavailable and outside blocks. */
function syntheticCloud(): FieldMosaic {
  const n = SIZE * SIZE, { scale, offset } = FIELD_ENCODINGS['surface-lcl-msl']!, values = new Uint16Array(n), flags = new Uint8Array(n);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const i = y * SIZE + x, block = ((y >> 3) * 8 + (x >> 3)) % 7;
    // Block 1 holds lone maybe cells in blue; block 6 hilltops, with a strip of sea along its west edge.
    const tier = block === 1 ? (x % 4 === 1 && y % 4 === 1 ? CLOUD_MAYBE : 0) : Math.min((x * 3 + y * 5 + ((x * y) >> 4)) % 9 >> 1, CLOUD_SPREADS);
    const land = block === 3 || (block === 6 && x % 8 < 2) ? 0 : CLOUD_LAND;
    flags[i] = block === 5 ? STATUS_OUTSIDE : block === 4 ? STATUS_UNAVAILABLE : (tier << CLOUD_TIER_SHIFT) | land | (block === 6 && (x + y) % 3 ? CLOUD_HILLS : 0);
    values[i] = block === 5 || block === 4 ? 0 : Math.round((500 + x * 50 + y * 15) * scale) + offset;
  }
  return { buildId: 'check', frame: 'f', layer: 'surface-lcl-msl', stride: 1, originX: 40, originY: 20, width: SIZE, height: SIZE, scale, offset, values, flags, bytes: n * 3, release() {} };
}

export interface LiftMapCheck { layer: string; compared: number; mismatched: number; maxDiff: number; drawn: number; sample?: { expected: number[]; actual: number[]; tex: [number, number] } }

/** A lift layer in a map theme, with a visible no-lift colour where the layer zeroes no-lift texels. */
function liftCheck(layer: LiftLayer, theme: MapTheme = 'stone') {
  const mosaic = syntheticMosaic(), picture = liftPicture(mosaic, layer, theme), noLift: Rgba = picture.zeroNoLift ? [10, 200, 30, 180] : [0, 0, 0, 0];
  return check(theme === 'stone' ? layer : `${layer} ${theme}`, mosaic, { ...picture, noLift }, liftRamp(theme));
}

function fieldCheck() {
  const mosaic = syntheticField(), kind = fieldKind({} as FieldMapSource);
  return check(mosaic.layer, mosaic, kind.picture(mosaic, 'thermal-velocity', null, 'slate'), kind.ramp('thermal-velocity', 'slate'));
}

/** Stars at native detail (hazard from the nearest cell), and with the coarse levels' weighted hazard rule. */
function starCheck(nearestStatus: boolean) {
  const mosaic = syntheticStars(), kind = fieldKind({} as FieldMapSource), picture = kind.picture(mosaic, 'star-rating', null, 'stone');
  return check(nearestStatus ? mosaic.layer : `${mosaic.layer} weighted`, mosaic, { ...picture, nearestStatus }, kind.ramp('star-rating', 'stone'));
}

/** Convergence at native detail (status and value from the nearest cell where one is not evaluated), and with its coarse rule (no-lift as zero, sink hidden). */
function convergenceCheck(nearestStatus: boolean) {
  const mosaic = syntheticConvergence(1), kind = fieldKind({} as FieldMapSource), picture = kind.picture(mosaic, 'bl-convergence', null, 'stone');
  const coarse = { ...kind.picture(syntheticConvergence(2), 'bl-convergence', null, 'stone'), values: mosaic.values, flags: mosaic.flags };
  return check(nearestStatus ? mosaic.layer : `${mosaic.layer} coarse`, mosaic, nearestStatus ? picture : coarse, kind.ramp('bl-convergence', 'stone'));
}

/** Cloud base from its prepared planes. */
function cloudCheck(): Promise<LiftMapCheck> {
  const mosaic = syntheticCloud(), kind = fieldKind({} as FieldMapSource);
  return check(mosaic.layer, mosaic, kind.picture(mosaic, 'surface-lcl-msl', null, 'stone'), kind.ramp('surface-lcl-msl', 'stone'));
}

/** Texel offsets around a sample that find an edge within about a pixel. */
const EDGE_PROBES = [[0.06, 0], [-0.06, 0], [0, 0.06], [0, -0.06]] as const;

async function check(layer: string, mosaic: LiftMosaic | FieldMosaic, picture: NumericPicture, ramp: Uint8Array): Promise<LiftMapCheck> {
  const parent = document.createElement('div');
  parent.style.cssText = `position:absolute;left:0;top:0;width:${CANVAS}px;height:${CANVAS}px`;
  document.body.append(parent);
  // Mosaic texels span lon 9.875 … 25.875 and lat −3.125 … 12.875.
  const viewState = { longitude: 17.875, latitude: 4.875, zoom: 4.9, pitch: 0, bearing: 0 };
  let drawn = 0;
  const pixels = await new Promise<Uint8Array>((resolve, reject) => {
    const deck = new Deck({
      parent, width: CANVAS, height: CANVAS, useDevicePixels: false, views: new MapView({ repeat: false }), viewState, controller: false,
      layers: [new LiftMapLayer({ id: 'lift', mosaic, mosaicSerial: 1, picture, ramp, rampSerial: 1, opacity: 1, grid, onDrawn: () => { drawn++; } })],
      onError: error => reject(error),
      onAfterRender: ({ device }) => {
        if (!drawn) return;
        const gl = (device as unknown as { gl: WebGL2RenderingContext }).gl, data = new Uint8Array(CANVAS * CANVAS * 4);
        gl.readPixels(0, 0, CANVAS, CANVAS, gl.RGBA, gl.UNSIGNED_BYTE, data);
        resolve(data);
        queueMicrotask(() => { deck.finalize(); parent.remove(); });
      }
    });
  });
  const viewport = new MapView({ repeat: false }).makeViewport({ width: CANVAS, height: CANVAS, viewState });
  if (!viewport) throw new Error('Missing viewport');
  const expected = new Uint8Array(4), probe = new Uint8Array(4);
  let compared = 0, mismatched = 0, maxDiff = 0, sample: LiftMapCheck['sample'];
  const near = (value: number) => { const f = value - Math.floor(value); return f < 0.1 || f > 0.9; };
  for (let py = 1; py < CANVAS; py += 3) for (let px = 1; px < CANVAS; px += 3) {
    const [lon, lat] = viewport.unproject([px + 0.5, py + 0.5]) as [number, number];
    const tx = (lon - grid.lon0) / grid.dx - mosaic.originX + 0.5, ty = (lat - grid.lat0) / grid.dy - mosaic.originY + 0.5;
    if (tx < 0.5 || ty < 0.5 || tx > SIZE - 0.5 || ty > SIZE - 0.5 || near(tx) || near(ty) || near(tx - 0.5) || near(ty - 0.5)) continue;
    colourTexel(picture, tx, ty, ramp, expected, 0, px, CANVAS - 1 - py);
    // A band or hazard edge crossing this pixel: float32 on the GPU may land on either side, so only interiors compare.
    if (EDGE_PROBES.some(([dx, dy]) => { colourTexel(picture, tx + dx, ty + dy, ramp, probe, 0, px, CANVAS - 1 - py); return probe.some((value, channel) => Math.abs(value - expected[channel]!) > TOLERANCE); })) continue;
    const a = expected[3]!, premultiplied = [expected[0]! * a / 255, expected[1]! * a / 255, expected[2]! * a / 255, a];
    const offset = ((CANVAS - 1 - py) * CANVAS + px) * 4, actual = [...pixels.subarray(offset, offset + 4)];
    const diff = Math.max(...premultiplied.map((value, channel) => Math.abs(value - actual[channel]!)));
    compared++;
    maxDiff = Math.max(maxDiff, diff);
    if (diff > TOLERANCE) { mismatched++; sample ??= { expected: premultiplied.map(Math.round), actual, tex: [tx, ty] }; }
  }
  return { layer, compared, mismatched, maxDiff, drawn, sample };
}

(window as unknown as { liftMapCheck: () => Promise<LiftMapCheck[]> }).liftMapCheck = async () => [await liftCheck('usable-lift-msl'), await liftCheck('usable-lift-msl', 'classic'), await liftCheck('usable-lift-agl'), await fieldCheck(), await starCheck(true), await starCheck(false), await convergenceCheck(true), await convergenceCheck(false), await cloudCheck()];
