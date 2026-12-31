import { HOUR_MS } from './time.js';
/** Shared storage and wire-format limits consumed by producers and readers. */
export const CELL_BYTES = 5;
/** Wind overview heights in metres AGL and MSL. */
export const WIND_HEIGHTS = [20, 100, 250, 500, 750, 1000, 1500, 2000, 3000, 4000] as const;
export const WIND_MSL_HEIGHTS = [100, 250, 500, 750, 1000, 1500, 2000, 2500, 3000, 3500, 4500, 5500] as const;
/** Height above the model's ground of the wind aloft stored in a launch file, m. */
export const LAUNCH_FILE_WIND_AGL_M = 750;
/** Storm levels in the precipitation field and launch forecasts. */
export const PRECIP_DRY_LIGHTNING = 1, PRECIP_STORM = 2, PRECIP_LIGHTNING = 3;
export const PROFILE_PACK_FORMAT = 'native-column-profile-v1';
export const PROFILE_HEADER_BYTES = 8;
export const PROFILE_LEVEL_BYTES = 14;
export const MAX_PROFILE_LEVELS = 256;
export const PROFILE_PRESSURE_UNITS_PER_HPA = 10;
export const PROFILE_TEMPERATURE_UNITS_PER_C = 100;
export const PROFILE_WIND_UNITS_PER_MPS = 100;
export const PROFILE_OMEGA_UNITS_PER_PA_S = 10;
export const MAX_PACK_CHANNELS = 8192;
export const SAMPLE_BLOCK_SIZE = 16;
export const SAMPLE_BLOCK_MASK_BYTES = SAMPLE_BLOCK_SIZE ** 2 / 8;
/** Sparse coverage header followed by a block id and prefix per pair of output and halo masks. */
export const SPARSE_HEADER_BYTES = 60, SPARSE_INDEX_BYTES = 2 * Uint32Array.BYTES_PER_ELEMENT;
export const SPARSE_BLOCK_BYTES = SPARSE_INDEX_BYTES + 2 * SAMPLE_BLOCK_MASK_BYTES;
export const MAX_SPARSE_COVERAGE_BYTES = 256 * 1024 * 1024;
/** One extra row and column for interpolation over a block edge. */
export const SAMPLE_BLOCK_CELLS_WITH_HALO = (SAMPLE_BLOCK_SIZE + 1) ** 2;
export const MAX_SAMPLE_VALUES = 256;
export const MAX_FORECAST_SHARDS = 256;
export const MAX_SAMPLE_RANGE_BYTES = 256 * 1024;
export const RETENTION_DAYS = 2;
/** A displaced run may still be arriving on another tab. Cover seven days plus the held hour. */
export const WITHDRAWAL_TTL_MS = 169 * HOUR_MS;
export const MAX_RETAINED_BUILDS = 256;
export const MODEL_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
export const BUILD_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
export const MAX_NATIVE_ZOOM = 10;
export const RASTER_TILE_SIZE = 256;
export const MAX_TILE_BYTES = 1024 * 1024;
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

/** A second cold solve after this deadline would outlive the client request. */
export const ESTIMATE_DEADLINE_MS = 12_000;
/** Gateway statuses a client retries. */
export const isTransientStatus = (status: number): boolean => status === 502 || status === 503 || status === 504;
export const DEFAULT_PROBE_TIMEOUT_MS = 30_000;

export const PAGED_SPARSE_ROOT_LIMIT = 2 * 1024 * 1024;

/** The sole zoom under a ridge build prefix. Detail shares the pinned base terrain. */
export function ridgeZoom(build: string): 10 | 11 | undefined {
  if (/^ridge-v2-[0-9a-f]{8}-\d{8}T\d{4}Z$/.test(build)) return 10;
  const match = /^ridge-v3-fa356a37-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(build);
  if (!match || match[1] === '0000') return;
  const [, year, month, day, hour, minute, second] = match;
  const stamp = `${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`, time = Date.parse(stamp);
  if (Number.isFinite(time) && new Date(time).toISOString() === stamp) return 11;
}
