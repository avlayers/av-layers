/** Near-surface stability for the Cloud base field's stable-air bits (`STABLE_SHIFT` in `@av/contracts/wind-data`). */
import { CLOUD_LAND_MIN_M, STABLE_NONE, STABLE_SHIFT, STABLE_SLIGHT, STABLE_SLIGHT_K, STABLE_STRONG, STABLE_STRONG_K, STABLE_UNKNOWN, SURFACE_STABILITY as P } from '@av/contracts/wind-data';
import type { NativeDiagnosticInput } from '@av/soaring';
import { potentialTemperatureK, THERMODYNAMIC_CONSTANTS } from '@av/thermodynamics';
import { neighbourhood } from './convergence.js';
import type { NormalizedFrame } from './inputs.js';

const { kelvinOffset: K } = THERMODYNAMIC_CONSTANTS, SCREEN_M = 2;

type StabilityColumn = Pick<NativeDiagnosticInput, 'terrainM' | 'surfaceTemperatureC' | 'surfacePressureHpa'> & { levels: readonly { heightM: number; temperatureC: number; pressureHpa?: number | null }[] };

/** The column's potential temperature rise in K from 2 m to its level nearest 100 m above the ground, per 98 m; NaN without a level in range. */
export function surfaceStabilityK(input: StabilityColumn, count: number): number {
  const ground = input.terrainM, surface = potentialTemperatureK(input.surfaceTemperatureC + K, input.surfacePressureHpa ?? NaN);
  let best = -1, bestDistance = Infinity;
  for (let j = 0; j < count; j++) {
    const agl = input.levels[j]!.heightM - ground, distance = Math.abs(agl - P.targetAglM);
    if (agl >= P.minAglM && agl <= P.maxAglM && distance < bestDistance) { best = j; bestDistance = distance; }
  }
  if (best < 0 || !Number.isFinite(surface)) return NaN;
  const level = input.levels[best]!, theta = potentialTemperatureK(level.temperatureC + K, level.pressureHpa ?? NaN);
  return (theta - surface) * P.scaleM / (Math.min(level.heightM - ground, P.deepAglM) - SCREEN_M);
}

const stableClass = (k: number): number => Number.isNaN(k) ? STABLE_UNKNOWN : k <= STABLE_SLIGHT_K ? STABLE_NONE : k <= STABLE_STRONG_K ? STABLE_SLIGHT : STABLE_STRONG;

/** Collects each active column's rise; `finish` applies the coast rule and hands each column its shifted stable-air bits. */
export function surfaceStabilityPass(frame: NormalizedFrame) {
  const { grid, activeIndices } = frame, { width, height, wrapLongitude } = grid, n = activeIndices.length;
  const { ordinal } = neighbourhood(grid, activeIndices), rise = new Float32Array(n).fill(NaN), sea = new Uint8Array(n);
  function column(i: number, input: NativeDiagnosticInput, count: number): void {
    rise[i] = surfaceStabilityK(input, count);
    sea[i] = input.terrainM <= CLOUD_LAND_MIN_M ? 1 : 0;
  }
  const at = (x: number, y: number): number => {
    if (wrapLongitude) x = ((x % width) + width) % width;
    return x < 0 || x >= width || y < 0 || y >= height ? -1 : ordinal[y * width + x]!;
  };
  function finish(write: (i: number, bits: number) => void): void {
    for (let i = 0; i < n; i++) {
      let value = rise[i]!;
      if (sea[i]) {
        const index = activeIndices[i]!, x = index % width, y = (index - x) / width;
        let land = Infinity;
        for (let r = 1; r <= P.coastCells && land === Infinity; r++) {
          for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
            const j = Math.max(Math.abs(dx), Math.abs(dy)) === r ? at(x + dx, y + dy) : -1;
            if (j >= 0 && !sea[j] && rise[j]! < land) land = rise[j]!;
          }
        }
        if (land < value || (Number.isNaN(value) && land !== Infinity)) value = land;
      }
      write(i, stableClass(value) << STABLE_SHIFT);
    }
  }
  return { column, finish };
}
