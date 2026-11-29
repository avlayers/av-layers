/**
 * Browser check for the lift map layer: draws a synthetic mosaic that covers every status
 * branch and compares the read-back pixels with the CPU colouriser. Run by
 * scripts/lift-map-smoke.ts; not part of the app bundle.
 */
import { Deck, MapView } from '@deck.gl/core';
import type { LiftLayer, LiftMosaic } from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import { STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { encodeLift } from '@av/contracts/wind-data';
import { colourLiftTexel, liftRamp, type Rgba } from './src/features/lift-map/lift-colour';
import { LiftMapLayer } from './src/features/lift-map/lift-map-layer';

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

export interface LiftMapCheck { layer: LiftLayer; compared: number; mismatched: number; maxDiff: number; drawn: number; sample?: { expected: number[]; actual: number[]; tex: [number, number] } }

async function check(layer: LiftLayer): Promise<LiftMapCheck> {
  const parent = document.createElement('div');
  parent.style.cssText = `position:absolute;left:0;top:0;width:${CANVAS}px;height:${CANVAS}px`;
  document.body.append(parent);
  const mosaic = syntheticMosaic(), ramp = liftRamp('stone'), noLift: Rgba = layer === 'usable-lift-agl' ? [10, 200, 30, 180] : [0, 0, 0, 0];
  // Mosaic texels span lon 9.875 … 25.875 and lat −3.125 … 12.875.
  const viewState = { longitude: 17.875, latitude: 4.875, zoom: 4.9, pitch: 0, bearing: 0 };
  let drawn = 0;
  const pixels = await new Promise<Uint8Array>((resolve, reject) => {
    const deck = new Deck({
      parent, width: CANVAS, height: CANVAS, useDevicePixels: false, views: new MapView({ repeat: false }), viewState, controller: false,
      layers: [new LiftMapLayer({ id: 'lift', mosaic, mosaicSerial: 1, layer, ramp, rampSerial: 1, noLift, opacity: 1, grid, onDrawn: () => { drawn++; } })],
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
  const expected = new Uint8Array(4);
  let compared = 0, mismatched = 0, maxDiff = 0, sample: LiftMapCheck['sample'];
  const near = (value: number) => { const f = value - Math.floor(value); return f < 0.1 || f > 0.9; };
  for (let py = 1; py < CANVAS; py += 3) for (let px = 1; px < CANVAS; px += 3) {
    const [lon, lat] = viewport.unproject([px + 0.5, py + 0.5]) as [number, number];
    const tx = (lon - grid.lon0) / grid.dx - mosaic.originX + 0.5, ty = (lat - grid.lat0) / grid.dy - mosaic.originY + 0.5;
    if (tx < 0.5 || ty < 0.5 || tx > SIZE - 0.5 || ty > SIZE - 0.5 || near(tx) || near(ty) || near(tx - 0.5) || near(ty - 0.5)) continue;
    colourLiftTexel(mosaic, layer, tx, ty, ramp, noLift, expected);
    const a = expected[3]!, premultiplied = [expected[0]! * a / 255, expected[1]! * a / 255, expected[2]! * a / 255, a];
    const offset = ((CANVAS - 1 - py) * CANVAS + px) * 4, actual = [...pixels.subarray(offset, offset + 4)];
    const diff = Math.max(...premultiplied.map((value, channel) => Math.abs(value - actual[channel]!)));
    compared++;
    maxDiff = Math.max(maxDiff, diff);
    if (diff > TOLERANCE) { mismatched++; sample ??= { expected: premultiplied.map(Math.round), actual, tex: [tx, ty] }; }
  }
  return { layer, compared, mismatched, maxDiff, drawn, sample };
}

(window as unknown as { liftMapCheck: () => Promise<LiftMapCheck[]> }).liftMapCheck = async () => [await check('usable-lift-msl'), await check('usable-lift-agl')];
