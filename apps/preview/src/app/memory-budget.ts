import { WIND_FIELD_SAMPLER_BYTES, WIND_PREPARED_GRID_BYTES } from '@av/client/wind';

export const RASTER_PAN_TILES = 24;
export const WIND_TRAIL_WIDTH = 1.45;
export const WIND_DISPLAY_BYTES = 8 * 1024 * 1024;
export const WIND_FRAME_PREPARED_BYTES = WIND_PREPARED_GRID_BYTES + WIND_FIELD_SAMPLER_BYTES;
export const WIND_CACHE_CAPACITY_BYTES = 32 * 1024 * 1024;
/** Chunks of the numeric map (lift, Field, lines, rain), in their own cache so wind's horizon cannot evict them. */
export const MAP_CACHE_CAPACITY_BYTES = 16 * 1024 * 1024;
/** The launch gust's own chunks, so a background read evicts only older gust chunks: one z6 view (85 tiles of 12 KiB) and its layouts. */
export const GUST_CACHE_BYTES = 2 * 1024 * 1024, GUST_CACHE_ENTRIES = 256;
/** Entry cap of each numeric chunk cache. */
export const NUMERIC_CACHE_ENTRIES = 4096;
export const VIEWPORT_BYTES = 120 * 1024 * 1024;

interface WindHorizonProtectionInput {
  readonly totalFrames: number;
  readonly readyFrames: number;
  readonly numericAllocatedBytes: number;
  readonly numericCapacityBytes?: number;
  readonly horizonNumericRemainingBytes?: number | null;
  readonly displayReservedBytes?: number;
  readonly displayTargetBytes?: number;
  readonly processingHeadroomBytes?: number;
}

export function windHorizonProtectedBytes(input: WindHorizonProtectionInput): number {
  const missingFrames = Math.max(0, input.totalFrames - input.readyFrames);
  const numericCapRemaining = Math.max(0, (input.numericCapacityBytes ?? WIND_CACHE_CAPACITY_BYTES) - Math.max(0, input.numericAllocatedBytes));
  const numericRemaining = input.horizonNumericRemainingBytes !== undefined && input.horizonNumericRemainingBytes !== null && Number.isFinite(input.horizonNumericRemainingBytes)
    ? Math.min(numericCapRemaining, Math.max(0, input.horizonNumericRemainingBytes))
    : numericCapRemaining;
  const displayRemaining = Math.max(0, (input.displayTargetBytes ?? 0) - Math.max(0, input.displayReservedBytes ?? 0));
  if (missingFrames === 0) return displayRemaining;
  return numericRemaining + missingFrames * WIND_FRAME_PREPARED_BYTES + displayRemaining + Math.max(0, input.processingHeadroomBytes ?? 0);
}

export function preparationBudgetBytes(deviceMemory?: number, validatedHighMemory = false): number {
  if (Number.isFinite(deviceMemory) && deviceMemory! > 0 && deviceMemory! <= 4) return 128 * 1024 * 1024;
  return (validatedHighMemory && Number.isFinite(deviceMemory) && deviceMemory! > 4 ? 512 : 256) * 1024 * 1024;
}
