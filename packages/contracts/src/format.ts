/** Shared storage and wire-format limits consumed by producers and readers. */
export const CELL_BYTES = 5;
export const PROFILE_PACK_FORMAT = 'native-column-profile-v1';
export const PROFILE_HEADER_BYTES = 8;
export const PROFILE_LEVEL_BYTES = 14;
export const MAX_PROFILE_LEVELS = 256;
export const PROFILE_OMEGA_UNITS_PER_PA_S = 10;
export const MAX_PACK_CHANNELS = 8192;
export const SAMPLE_BLOCK_SIZE = 16;
export const MAX_SAMPLE_VALUES = 256;
export const MAX_FORECAST_SHARDS = 256;
export const MAX_SAMPLE_RANGE_BYTES = 256 * 1024;
export const RETENTION_DAYS = 2;
export const MAX_RETAINED_BUILDS = 256;
export const MODEL_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
export const BUILD_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
export const MAX_NATIVE_ZOOM = 10;
export const RASTER_TILE_SIZE = 256;
export const MAX_TILE_BYTES = 1024 * 1024;
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
/** Gateway statuses a client retries. */
export const isTransientStatus = (status: number): boolean => status === 502 || status === 503 || status === 504;
export const DEFAULT_PROBE_TIMEOUT_MS = 30_000;

export const PAGED_SPARSE_ROOT_LIMIT = 2 * 1024 * 1024;
