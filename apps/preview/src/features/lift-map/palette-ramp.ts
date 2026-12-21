import { PALETTES, paletteInterpolation } from '@av/contracts/layers';
import { compilePaletteColor, samplePaletteValueInto, type PaletteColorTable } from '@av/contracts/palette-color';
import { sampleStops } from '../../themes/palette';
import { themeLift, type MapTheme } from '../../themes/registry';

export const STOP_RAMP_SIZE = 1_024;
export const MAX_LIFT_VAL = 6_700;

let liftPalette: PaletteColorTable | null = null;
const rampCache = new Map<MapTheme, Uint8Array>();

/** The published lift palette, compiled once. */
export function compiledPalette(): PaletteColorTable {
  return liftPalette ??= compilePaletteColor(PALETTES.lift, paletteInterpolation(PALETTES.lift));
}

/**
 * A 1024-entry RGBA lift ramp from 0 to `MAX_LIFT_VAL`. Themes that remap use their stops;
 * a theme that draws the published palette (Classic) samples that palette, so its ramp keeps
 * the published bins.
 */
export function rampLutFor(theme: MapTheme): Uint8Array {
  let ramp = rampCache.get(theme);
  if (ramp) return ramp;
  ramp = new Uint8Array(STOP_RAMP_SIZE * 4);
  const option = themeLift(theme), published = !option.remap ? compiledPalette() : null;
  for (let i = 0; i < STOP_RAMP_SIZE; i++) {
    const val = (i / (STOP_RAMP_SIZE - 1)) * MAX_LIFT_VAL;
    if (published) samplePaletteValueInto(published, val, ramp, i * 4);
    else sampleStops(option.liftStops, val, ramp, i * 4);
  }
  rampCache.set(theme, ramp);
  return ramp;
}
