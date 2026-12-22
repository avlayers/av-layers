import { formatClimbRate, resolvedClimbUnit, type DisplayUnits, type GeoPoint, type PinnedBuild } from '@av/client';
import { METRES_PER_FOOT } from '@av/contracts/units';
import { FEET_PER_MINUTE_TO_MPS } from '@av/soaring';
import { lonNear, worldY } from '../map/mercator';
import { climbSwatch, swatchHtml } from '../point/tier-colours';
import type { RasterCrop } from '../sky/raster-crop';
import { CLIMB_COLOURS, hatchIndex, HIGHLIGHT, rampIndex, RidgeState } from './ridge-rules';
import { RIDGE_TOP_MPS } from './ridge-status';

/** Borrow the selected hour's indexed pixels only while its crop is current. */
export interface RidgeDisplay {
  readonly build: PinnedBuild;
  readonly frame: string;
  readonly view: RasterCrop;
  readonly pixels: Uint8ClampedArray;
}

export function pixel(at: GeoPoint, world: number) {
  return { x: Math.floor((lonNear(at.lon, 0) + 180) / 360 * world), y: Math.floor(worldY(at.lat, world)) };
}

export function indexAt(view: Pick<RasterCrop, 'worldSize' | 'left' | 'top' | 'width' | 'height'>, at: GeoPoint | null) {
  if (!at) return;
  const { x, y } = pixel(at, view.worldSize);
  const col = ((x - view.left) % view.worldSize + view.worldSize) % view.worldSize, row = y - view.top;
  if (col < view.width && row >= 0 && row < view.height) return row * view.width + col;
}

/** A cell holds either net climb in m/s or a reason. Never blend across a hazard boundary. */
function ridgeValue(pixel: number) {
  if (!pixel) return '–';
  if (pixel <= CLIMB_COLOURS) return rampIndex(pixel) / 255 * RIDGE_TOP_MPS;
  if (pixel === HIGHLIGHT || pixel < hatchIndex(RidgeState.Lee)) return 'too strong';
  if (pixel < hatchIndex(RidgeState.Stable)) return 'lee';
  if (pixel < hatchIndex(RidgeState.Unknown)) return 'inversion';
  return 'unknown';
}

export function readRidge({ build, frame, view, pixels }: RidgeDisplay, lat: number, lon: number, pin: GeoPoint | null = null, pinMps: number | null = null) {
  const index = indexAt(view, { lat, lon });
  if (index === undefined) return null;
  const cell = ridgeValue(pixels[index]!);
  // The open point card has the unrounded sample for this hour at one cell.
  const sampled = typeof cell === 'number' && pinMps !== null && pinMps > 0 && index === indexAt(view, pin);
  return { build, frame, layer: 'ridge' as const, value: sampled ? pinMps : cell, capped: !sampled && cell === RIDGE_TOP_MPS };
}

export type RidgeReading = NonNullable<ReturnType<typeof readRidge>>;

export function ridgeHtml({ value, capped }: RidgeReading, units: DisplayUnits) {
  if (typeof value !== 'number') return `<span>${value}</span>`;
  // The painter rounds to the nearest ramp sample and clips at 255. Round its lower bound down.
  const climb = resolvedClimbUnit(units);
  const step = climb === 'ft/min' ? 5 * FEET_PER_MINUTE_TO_MPS : climb === 'ft/s' ? 0.1 * METRES_PER_FOOT : 0.1;
  const text = capped ? '>' + formatClimbRate(Math.floor(value * 254.5 / 255 / step) * step, units) : formatClimbRate(value, units, value < 0.05 ? 2 : 1);
  return swatchHtml(text, climbSwatch(value));
}
