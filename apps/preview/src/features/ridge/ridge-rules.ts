/**
 * The Ridge Field's rules and hatch colours, shared by the painter (ridge-render.ts) and the key (ridge-key.ts).
 * See docs/research/ridge-lift.md#method.
 */
import { LEE_MIN_MPS } from '@av/soaring/ridge';

export {
  CLIFF_SLOPE, DESCENT_M, FACE_AVERAGE_M, FACE_HEIGHT_M, FACE_SLOPE, LEE_CARRY, LEE_MAX_M, LEE_MIN_MPS,
  RELIEF_MIN_M, RIDGE_WIND_AGL_M, RIX_K, SINK_MPS, STABLE_MAX_MPS, TOO_STRONG_GUST_MPS, TOO_STRONG_MPS, WAKE_DROP_M, WAKE_MAX_M
} from '@av/soaring/ridge';

export const TILE_PX = 512, LATTICE = 17;
/** Upwind sides to pad for the same terrain in the loader and the worker. */
export function leeMargin(wind: { u: Float32Array; v: Float32Array }, margin: number) {
  let west = 0, east = 0, south = 0, north = 0;
  for (let k = 0; k < wind.u.length; k++) {
    const u = wind.u[k]!, v = wind.v[k]!;
    if (!(Math.hypot(u, v) >= LEE_MIN_MPS)) continue;
    if (u > 0) west = margin; else if (u < 0) east = margin;
    if (v > 0) south = margin; else if (v < 0) north = margin;
  }
  return { west, east, south, north };
}

/** Stable class where the hour's stability failed to load: ground with relief reads unknown, like a missing gust. */
export const STABLE_LOST = 255;

export const RidgeState = { Clear: 0, Climb: 1, TooStrong: 2, Lee: 3, Stable: 4, Unknown: 5 } as const;
export type RidgeState = (typeof RidgeState)[keyof typeof RidgeState];

/** Hatch ink: too strong in near-black, outside Climb's green-to-magenta ramp. */
export const HATCH: Readonly<Record<number, readonly [number, number, number, number]>> = {
  [RidgeState.TooStrong]: [28, 28, 34, 255], [RidgeState.Lee]: [8, 24, 78, 255], [RidgeState.Stable]: [48, 10, 67, 255], [RidgeState.Unknown]: [28, 28, 28, 255]
};

/** Light backing for all hatches, even over dark relief. */
export const HATCH_GROUND = [255, 255, 255, 114] as const;

/** One byte per prepared pixel. Clear, 246 climb colours, four hatch pairs and the strong-wind highlight. */
export const CLIMB_COLOURS = 246, HIGHLIGHT = 255;
/** The same ramp sample supplies the painted colour and its net climb readout. */
export const rampIndex = (pixel: number) => Math.round(pixel * 255 / CLIMB_COLOURS);
export const hatchIndex = (state: RidgeState) => CLIMB_COLOURS + 1 + (state - RidgeState.TooStrong) * 2;
export type RidgeImage = Pick<ImageData, 'width' | 'height' | 'data'> & {
  /** Net climb at the selected pixel, before the colour ramp rounds and clips it. */
  sample?: { index: number; mps: number | null };
};

export function ridgePalette(ramp: Uint8Array, hatches: boolean) {
  const bytes = new Uint8Array(1024), palette = new Uint32Array(bytes.buffer), colours = new Uint32Array(ramp.buffer, ramp.byteOffset, 256);
  for (let i = 1; i <= CLIMB_COLOURS; i++) palette[i] = colours[rampIndex(i)]!;
  for (const state of [RidgeState.TooStrong, RidgeState.Lee, RidgeState.Stable, RidgeState.Unknown]) {
    if (state !== RidgeState.Unknown && !hatches) continue;
    const ink = HATCH[state]!, start = hatchIndex(state) * 4;
    bytes.set(HATCH_GROUND, start);
    bytes.set(ink, start + 4);
  }
  if (hatches) bytes.set([255, 255, 255, 230], HIGHLIGHT * 4);
  return palette;
}

/** Expand only the selected hour, reusing its display surface. */
export function colourRidge(source: Uint8ClampedArray, palette: Uint32Array, out: Uint8ClampedArray) {
  const pixels = new Uint32Array(out.buffer, out.byteOffset, source.length);
  for (let i = 0; i < source.length; i++) pixels[i] = palette[source[i]!]!;
  return out;
}
