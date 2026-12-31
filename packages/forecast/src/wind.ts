import { SURFACE_WIND_AGL_M } from '@av/soaring/parameters';
import { THERMODYNAMIC_CONSTANTS } from '@av/thermodynamics/constants';
import type { WindColumn, WindLevel, WindVector } from '@av/records/wind';
import type { NormalizedFrame } from './inputs.js';

type SlotField = { values: Float32Array; missing: Uint8Array } | undefined;
const slotValue = (field: SlotField, slot: number): number | null =>
  field && !field.missing[slot] && Number.isFinite(field.values[slot]) ? field.values[slot] : null;
const windPair = (u: number | null, v: number | null): WindVector | null => u === null || v === null ? null : { u, v };

/** The wind column of one frame slot, with the 10 m wind placed below the first level above ground. */
export function normalizedWindColumn(frame: NormalizedFrame, slot: number): WindColumn {
  if (!Number.isSafeInteger(slot) || slot < 0 || slot >= frame.activeIndices.length) throw new RangeError('Invalid frame slot');
  const terrain = frame.missing.terrain[slot] ? NaN : frame.terrainM[slot];
  const groundPressure = frame.missing.surfacePressure[slot] ? NaN : frame.surfacePressurePa[slot];
  const surface = windPair(slotValue(frame.auxSurface?.u10mMps, slot), slotValue(frame.auxSurface?.v10mMps, slot));
  const groundValid = Number.isFinite(terrain) && Number.isFinite(groundPressure) && groundPressure > 0;
  const surfaceHeight = Math.fround(terrain + SURFACE_WIND_AGL_M);
  let canAnchor = groundValid && surface !== null && surfaceHeight > terrain;
  // A spare slot retains every missing native interval when adding the 10 m anchor.
  const levels: WindLevel[] = [null];
  let previousHeight = -Infinity;
  for (let i = 0; i < frame.hgtM.length; i++) {
    const rawHeight = frame.missing.hgt[i][slot] ? NaN : frame.hgtM[i][slot];
    const height = Math.fround(rawHeight);
    const pressure = frame.pressurePa ? (frame.missing.pressure![i][slot] ? NaN : frame.pressurePa[i][slot]) : frame.pressureLevelsHpa![i] * THERMODYNAMIC_CONSTANTS.pascalsPerHectopascal;
    const wind = windPair(slotValue(frame.auxLevels?.uWindMps?.[i], slot), slotValue(frame.auxLevels?.vWindMps?.[i], slot));
    const monotonic = Number.isFinite(height) && height > terrain && height > previousHeight;
    const level = groundValid && Number.isFinite(pressure) && pressure > 0 && pressure < groundPressure && monotonic && wind ? { height, wind } : null;
    if (level) previousHeight = height;
    levels.push(level);
    if (canAnchor && !((Number.isFinite(pressure) && pressure >= groundPressure) || (Number.isFinite(height) && height <= terrain))) {
      if (level && surfaceHeight < height) levels[i] = { height: surfaceHeight, wind: surface! };
      canAnchor = false;
    }
  }
  return { surface, levels };
}
