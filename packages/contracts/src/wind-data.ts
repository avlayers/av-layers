import { STORED_STEPS_PER_STAR } from '@av/soaring/parameters';
import * as z from './zod.ts';
import { PRECIP_DRY_LIGHTNING, PRECIP_STORM, PRECIP_LIGHTNING } from './weather.js';
import { parseBoundedJson, ResourceLimitError } from './json.ts';
import { nearerContributor, type Grid } from './geometry.ts';
import type { SamplePlan } from './sample-reduction.ts';
import { STATUS_MASK, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_VALID, SUPPORT_MASK, type LayerId } from './layers.ts';

/** Wind overview heights in metres AGL and MSL. */
export const WIND_HEIGHTS = [20, 100, 250, 500, 750, 1000, 1500, 2000, 3000, 4000] as const;
export const WIND_MSL_HEIGHTS = [100, 250, 500, 750, 1000, 1500, 2000, 2500, 3000, 3500, 4500, 5500] as const;
export const WIND_OVERVIEW_TILE_SIZE = 32;
/** Overview mode index for top of usable lift (`0` = surface, `1..10` = `WIND_HEIGHTS` AGL, `11` = top of lift). */
export const WIND_LIFT_MODE = WIND_HEIGHTS.length + 1;
/** Wind heights an overview carries: `0..11` as above, plus `12..23` = `WIND_MSL_HEIGHTS` MSL. */
export const WIND_OVERVIEW_MODES = WIND_LIFT_MODE + 1 + WIND_MSL_HEIGHTS.length;
export const WIND_OVERVIEW_CELLS = WIND_OVERVIEW_TILE_SIZE ** 2;
/** One mode of one overview tile: int16 u plane, int16 v plane, uint8 status plane. */
export const WIND_OVERVIEW_CHUNK_BYTES = WIND_OVERVIEW_CELLS * 5;
/** Stored overview wind = round(m/s × WIND_SPEED_SCALE), as int16. Covers ±327.67 m/s. */
export const WIND_SPEED_SCALE = 100;
/** WND2 chunk. Each column starts with a surface vector (Float32 u and v, one status byte).
 * Each upper level adds a Float32 height before its vector. */
export const MAX_WIND_LEVELS = 256, MAX_WIND_TILE_SIZE = 16, MAX_WIND_FRAMES = 256;
export const WIND_HEADER_BYTES = 12;
/** Online views of the authenticated columns. Surface omits every upper level. TOL preserves the
 * sampling brackets for the native lift map and marks unused levels unavailable before gzip. */
export const WIND_SURFACE = 'wind-surface';
export const WIND_TOL = 'wind-tol';
/** One native donor's horizontal support is exactly one or two fine cells on these aligned grids. */
export function topWindRatio(native: Grid, fine: Grid): 1 | 2 | undefined {
  if (native.kind !== 'regular-latlon' || fine.kind !== 'regular-latlon' || native.wrapLongitude || fine.wrapLongitude
    || native.lon0 !== fine.lon0 || native.lat0 !== fine.lat0) return;
  if (native.dx === fine.dx && native.dy === fine.dy) return 1;
  if (native.dx === 2 * fine.dx && native.dy === 2 * fine.dy) return 2;
}
export const WIND_VECTOR_BYTES = 2 * Float32Array.BYTES_PER_ELEMENT + 1;
export const WIND_LEVEL_BYTES = Float32Array.BYTES_PER_ELEMENT + WIND_VECTOR_BYTES;
export const windColumnBytes = (levels: number): number => WIND_VECTOR_BYTES + levels * WIND_LEVEL_BYTES;
export const WIND_CHUNK_LIMIT = 256 * 1024;
export const WIND_INDEX_ENTRIES = 512;
/** One chunk-span request: at most this many tiles of one index page and this many bytes. */
export const WIND_SPAN_MAX_TILES = 64, WIND_SPAN_MAX_BYTES = 1024 * 1024;
/** A frame span has inclusive endpoints in a single index page. Series runs use a separate length limit. */
export function validFrameSpan(first: number, last: number): boolean {
  return Number.isSafeInteger(first) && Number.isSafeInteger(last) && first >= 0 && last >= first
    && last - first < WIND_SPAN_MAX_TILES && Math.floor(first / WIND_INDEX_ENTRIES) === Math.floor(last / WIND_INDEX_ENTRIES);
}

/**
 * Shared frame and series pack limits on spans, response bytes and decoded query value length.
 * The API holds a response's bytes four times over against 16 MiB an isolate, so a pack stays small enough for a dozen at once.
 */
export const WIND_PACK_MAX_SPANS = 32, WIND_PACK_MAX_BYTES = 512 * 1024, WIND_PACK_MAX_QUERY_CHARS = 2048;
export const WIND_ROOT_LIMIT = 1024 * 1024;
export const WIND_FRAME_LIMIT = 32 * 1024;
export const WIND_FRAME_MAX_PAGES = 128;
export const WIND_FINE_CELL_BYTES = 10;
/**
 * Map-data frame descriptor version the batch writes: both lift layers and the lift pyramid, fine and lift
 * chunks as byte planes, scalar field pyramids, and `WIND_MSL_HEIGHTS` overview modes after the AGL ones.
 * Readers accept `WIND_FRAME_VERSIONS`; at the next bump it lists the old and new version until no retained
 * build or saved area has the old one, so a client deploy can precede the batch one.
 */
export const WIND_FRAME_VERSION = 6;
const WIND_FRAME_VERSIONS = [WIND_FRAME_VERSION] as const;
/** Stored lift = round(metres) + LIFT_VALUE_OFFSET, as uint16. Covers −1000 … 64535 m. */
export const LIFT_VALUE_OFFSET = 1000;
export const LIFT_OVERVIEW_TILE_SIZE = 32;
/** uint16 MSL, uint16 AGL, uint8 MSL flags, uint8 AGL flags. */
export const LIFT_OVERVIEW_CELL_BYTES = 6;
export const FIELD_TILE_SIZE = 64;
/** uint16 stored value, uint8 flags (status bits 0–1, support bits 2–7). */
export const FIELD_CELL_BYTES = 3;
export const FIELD_CHUNK_BYTES = FIELD_TILE_SIZE ** 2 * FIELD_CELL_BYTES;
/**
 * Most scalar fields one frame descriptor carries: room past the published layers, so clients already installed read a build that adds one.
 * Binding build caps past 13 fields: HRDPS `WIND_FRAME_LIMIT` (32,584 / 32,768 B, no slot left) and RRFS `BUILD_BUDGETS.numericBytes` (124.32 / 128 GiB).
 * The estimate counts every entry for every model; a real HRDPS descriptor is about 5 KB smaller.
 */
const MAX_FRAME_FIELDS = 16;
/** Chunk kind of scalar field `layer`. Its chunks hold every pyramid level, finest first (see `fieldLevelOffsets`). */
export const fieldKind = (layer: string): string => `field-${layer}`;

/**
 * How a layer is stored as a scalar field: stored = round(value × scale) + offset, as uint16.
 * `aggregate` reduces 2×2 valid children to one coarser cell: `mean`, or `max`, the most positive
 * valid child, so a thin line of ascent survives zooming out and a sink beside it cannot hide it.
 * `stars` reads the native cells under each coarser cell: the second-best valid value, and the
 * hazard (no-lift) share of rated cells in flag bits 2–5 as fifteenths (`STAR_HAZARD_SHIFT`).
 * `rain` is `mean` with the strongest storm level of the covered children in bits 2–3 (`PRECIP_STORM_MASK`).
 * `cover` packs native mean and maximum percent into the low and high bytes respectively. The six
 * support bits hold valid share, 0 for empty, 63 for complete.
 * `cloud-base` reads the native cells under each coarser cell, as `stars` does, for the cloud tier, hilltop and land bits (`CLOUD_TIER_SHIFT`).
 */
export interface FieldEncoding { readonly scale: number; readonly offset: number; readonly aggregate: 'mean' | 'max' | 'min' | 'stars' | 'rain' | 'cloud-base' | 'cover' }
/** Star rating field cells carry their hazard share, 0–15 fifteenths, at this bit; no-lift when it reaches half. Bit 6 marks missing hazard checks (`hazard-data-missing`). */
export const STAR_HAZARD_SHIFT = 2, STAR_HAZARD_MAX = 0x0f, STAR_HAZARD_MISSING = 1 << 6;
export const STAR_NO_LIFT_SHARE = 0.5;
/**
 * Precip-rate field cells carry a storm level in bits 2–3: 0 none, `PRECIP_DRY_LIGHTNING` (1) dry lightning
 * (model lightning with CAPE nearby, rain below `rainMmPerHour`, RRFS), `PRECIP_STORM` (2) a thunderstorm (rain with CAPE
 * nearby, `STORM_BOLT_PARAMETERS`), `PRECIP_LIGHTNING` (3) a thunderstorm with model lightning nearby (RRFS).
 * Point samples publish the level separately as `storm-level`.
 */
export const PRECIP_STORM_SHIFT = 2, PRECIP_STORM_MASK = 3 << PRECIP_STORM_SHIFT;
export { PRECIP_DRY_LIGHTNING, PRECIP_STORM, PRECIP_LIGHTNING };
/** The storm level a point sample reaches, including an interpolated value. */
export function stormCode(value: number | null | undefined): 0 | 1 | 2 | 3 {
  if (value == null) return 0;
  return value >= PRECIP_LIGHTNING ? PRECIP_LIGHTNING : value >= PRECIP_STORM ? PRECIP_STORM : value >= PRECIP_DRY_LIGHTNING ? PRECIP_DRY_LIGHTNING : 0;
}
/** Least rain (mm/h) the map draws, and a native wet storm bolt's own rain. */
export const MIN_RAIN_MMH = 0.15;
/**
 * The storm bolt a rain-field cell carries, as the map draws it: the level in flag bits 2–3 whatever the cell's rain status,
 * except that a native wet bolt needs `rate` ≥ `MIN_RAIN_MMH` of its own (the rule read the wettest cell nearby); dry
 * lightning and coarser cells may be dry. `rate` is the cell's mm/h, or null where its rain is not valid. 0 is no bolt.
 */
export function boltLevel(flags: number, rate: number | null, stride: number): 0 | 1 | 2 | 3 {
  const level = ((flags & PRECIP_STORM_MASK) >> PRECIP_STORM_SHIFT) as 0 | 1 | 2 | 3;
  return level === 0 || (stride === 1 && level !== PRECIP_DRY_LIGHTNING && (rate ?? 0) < MIN_RAIN_MMH) ? 0 : level;
}
/**
 * Surface-LCL field cells (the Cloud base Field) carry, in map-data only:
 * bits 2–3 the cloud tier (`CLOUD_BLUE` thermals more than `CLOUD_MAYBE_M` short of the base, `CLOUD_MAYBE` within it,
 * `CLOUD_CUMULUS` the column's cumulus, `CLOUD_SPREADS` cumulus that overdevelops), bit 4 `CLOUD_HILLS` (a daylight land cell
 * with thermals whose base is below its ridge reference plus `CLOUD_HILLS_MARGIN_M`, the ridge at least `CLOUD_HILLS_RELIEF_M`
 * above the model ground) and bit 5 `CLOUD_LAND` (model terrain above `CLOUD_LAND_MIN_M`). Sample packs never carry them.
 */
export const CLOUD_TIER_SHIFT = 2, CLOUD_TIER_MASK = 3 << CLOUD_TIER_SHIFT, CLOUD_HILLS = 1 << 4, CLOUD_LAND = 1 << 5;
export const CLOUD_BLUE = 0, CLOUD_MAYBE = 1, CLOUD_CUMULUS = 2, CLOUD_SPREADS = 3;
export const CLOUD_MAYBE_M = 200, CLOUD_HILLS_MARGIN_M = 400, CLOUD_HILLS_RELIEF_M = 300, CLOUD_LAND_MIN_M = 1;
/**
 * Surface-LCL field bits 6–7, map-data only: near-surface stability for the Ridge Field's stable-air hatch. The potential
 * temperature rise from 2 m to the native level nearest `targetAglM` within [`minAglM`, `maxAglM`] above model ground, per
 * `scaleM` of height (a level above `deepAglM` counts as `deepAglM` up, so a coarse isobaric level keeps a shallow
 * inversion), is `STABLE_NONE` up to `STABLE_SLIGHT_K`, `STABLE_SLIGHT` up to `STABLE_STRONG_K`, then `STABLE_STRONG`;
 * `STABLE_UNKNOWN` without a level in range. A sea cell (no `CLOUD_LAND`) takes the lesser of its own rise and its nearest
 * land cells' within `coastCells` grid cells, so a coast draws when either side mixes.
 */
export const STABLE_SHIFT = 6, STABLE_MASK = 3 << STABLE_SHIFT, STABLE_UNKNOWN = 0, STABLE_NONE = 1, STABLE_SLIGHT = 2, STABLE_STRONG = 3;
export const STABLE_SLIGHT_K = 0.5, STABLE_STRONG_K = 1;
export const SURFACE_STABILITY = { minAglM: 50, maxAglM: 400, targetAglM: 100, deepAglM: 150, scaleM: 98, coastCells: 2 } as const;

/** Layers map-data publishes as scalar fields, in descriptor order. The batch writes and the preview draws from these entries. */
export const FIELD_ENCODINGS: Readonly<Partial<Record<LayerId, FieldEncoding>>> = {
  // 0.01 mm/h, 0 … 655.35 mm/h.
  'precip-rate': { scale: 100, offset: 0, aggregate: 'rain' },
  // 0.01 m/s, −10 … 645.35 m/s.
  'thermal-velocity': { scale: 100, offset: 1000, aggregate: 'mean' },
  // 1 mm/s, ±32.768 m/s; `max` keeps a thin line of ascent when zoomed out.
  'bl-convergence': { scale: 1000, offset: 32768, aggregate: 'max' },
  'bl-w': { scale: 1000, offset: 32768, aggregate: 'max' },
  // 0.05 stars, exact steps of the stored rating.
  'star-rating': { scale: STORED_STEPS_PER_STAR, offset: 0, aggregate: 'stars' },
  // Launch marks and Ridge read the raw gust before any interval-maximum adjustment. Negative gusts are unavailable.
  'wind-gust-10m': { scale: 100, offset: 0, aggregate: 'max' },
  // 25 J/kg, 0 … 1.6 MJ/kg as the model's own parcel (surface-based, mixed-layer or most-unstable).
  // Keep `aggregate: 'mean'` while 7-day retained mean-pooled builds exist so preview does not mislabel them `≤`;
  // batch max-pools `cape-jkg` at XC strides (`stride² <= 64`) and averages above.
  'cape-jkg': { scale: 0.04, offset: 0, aggregate: 'mean' },
  // 1 m, −1,000 … 64,535 m MSL: the surface LCL, with the cloud tier and hilltop bits (`CLOUD_TIER_SHIFT`). The Cloud base Field draws it.
  'surface-lcl-msl': { scale: 1, offset: 1000, aggregate: 'cloud-base' },
  // 1%, 0 … 100% mean (low byte) and peak (high byte), with valid share in support bits 2–7.
  'cloud-cover-total': { scale: 1, offset: 0, aggregate: 'cover' },
  'cloud-cover-low': { scale: 1, offset: 0, aggregate: 'cover' },
  // 1 m, 0 … 60,000 m; `min` preserves valley fog when zoomed out.
  visibility: { scale: 1, offset: 0, aggregate: 'min' },
  // 0.1 hPa, 0 … 6,553.5 hPa: isobars at any view width from one field read.
  'mslp-hpa': { scale: 10, offset: 0, aggregate: 'mean' }
};
/** Fields only the online map reads, one hour at a time. Offline packs and the series copy leave them out. */
export const MAP_ONLY_FIELDS: ReadonlySet<LayerId> = new Set<LayerId>(['mslp-hpa']);
/**
 * Map-data scalar field carrying the terrain datum (m MSL) that overview `WIND_HEIGHTS` layers are
 * indexed above: 1 m, −1,000 … 64,535 m, aggregated by `mean` to match the overview pyramid.
 * A shared v6 layout guarantees identical shards of this field across all frames of the build.
 */
export const OVERVIEW_TERRAIN_FIELD = 'overview-terrain-m' as const;
export const OVERVIEW_TERRAIN_ENCODING: FieldEncoding = { scale: 1, offset: LIFT_VALUE_OFFSET, aggregate: 'mean' };
/** Native `overview-terrain-m` support bits 2–7 store `ceil(max(0, maxFineM - datumM) / 64)` (`0..63`, up to `+4,032 m` sub-cell ridge crest). */
export const OVERVIEW_TERRAIN_CREST_SHIFT = 2, OVERVIEW_TERRAIN_CREST_STEP_M = 64;

/** Byte offsets inside one interleaved 10-byte fine cell (little-endian, byte 9 reserved). */
export const FINE_CELL = { terrain: 0, liftMsl: 2, liftAgl: 4, mslFlags: 6, aglFlags: 7, packed: 8 } as const;
/** `FINE_CELL.packed` bit set on output cells; halo cells lack it. */
export const FINE_CELL_OUTPUT = 16;
export const WIND_FINE_TILE_SIZE = 64;
/** Online projection of a fine chunk. Two little-endian MSL planes and its flags, halo marked outside. */
export const FINE_TOP = 'fine-top';
export const FINE_TOP_BYTES = 3 * WIND_FINE_TILE_SIZE ** 2;

/** Outside carries no support. */
export const validLiftFlags = (flags: number): boolean => (flags & ~(STATUS_MASK | SUPPORT_MASK)) === 0 && ((flags & STATUS_MASK) !== STATUS_OUTSIDE || flags === STATUS_OUTSIDE);

type GridCell = { readonly row: number; readonly column: number };

/** A stored chunk slot, or -1 when the mask excludes this tile. */
export function windSlot(grid: Grid, size: number, mask: TileMask | null | undefined, item: GridCell): number {
  const tile = Math.floor(item.row / size) * Math.ceil(grid.width / size) + Math.floor(item.column / size);
  return mask ? mask.slot(tile) : tile;
}

/** Byte offset of a cell in its interleaved fine chunk. */
export const fineCellOffset = (item: GridCell): number =>
  ((item.row % WIND_FINE_TILE_SIZE) * WIND_FINE_TILE_SIZE + item.column % WIND_FINE_TILE_SIZE) * WIND_FINE_CELL_BYTES;

/** Terrain has no lift state. Its packed byte carries only status and the output bit. */
export function validFineTerrain(view: DataView, pos: number): boolean {
  const packed = view.getUint8(pos + FINE_CELL.packed);
  return (packed & ~(STATUS_MASK | FINE_CELL_OUTPUT)) === 0 && (packed & STATUS_MASK) !== STATUS_NO_LIFT && view.getUint8(pos + 9) === 0;
}

/** Distinct fine DEM tiles a point needs, in contributor order. */
export function fineTerrainSlots(grid: Grid, plan: SamplePlan, mask: TileMask | null): number[] {
  const slots: number[] = [];
  for (const cell of plan.contributors) {
    const slot = windSlot(grid, WIND_FINE_TILE_SIZE, mask, cell);
    if (slot >= 0 && !slots.includes(slot)) slots.push(slot);
  }
  return slots;
}

interface FineTerrain {
  readonly elevationM: number | null;
  readonly status: 'valid' | 'outside-domain' | 'unavailable';
  readonly interpolated: boolean;
}

/** Static fine DEM in m MSL. A masked donor permits nearest fallback. A missing tile withholds the sample. */
export function sampleFineTerrain(
  grid: Grid, plan: SamplePlan, mask: TileMask | null, tiles: ReadonlyMap<number, DataView>,
  validCell: (view: DataView, pos: number) => boolean
): FineTerrain | 'invalid' {
  let nearest = plan.contributors[0]!, nearestPacked = STATUS_OUTSIDE, nearestM = 0;
  let missing = false, blended = 0;
  for (const cell of plan.contributors) {
    const slot = windSlot(grid, WIND_FINE_TILE_SIZE, mask, cell);
    let packed = STATUS_OUTSIDE, elevationM = 0;
    if (slot >= 0) {
      const view = tiles.get(slot);
      if (!view) return { elevationM: null, status: 'unavailable', interpolated: false };
      const pos = fineCellOffset(cell);
      if (!validCell(view, pos)) return 'invalid';
      packed = view.getUint8(pos + FINE_CELL.packed);
      elevationM = view.getInt16(pos + FINE_CELL.terrain, true);
    }
    missing ||= (packed & STATUS_MASK) !== STATUS_VALID;
    blended += elevationM * cell.weight;
    if (cell === nearest || nearerContributor(cell.weight, cell.row, cell.column, nearest.weight, nearest.row, nearest.column)) {
      nearest = cell;
      nearestPacked = packed;
      nearestM = elevationM;
    }
  }
  const status = nearestPacked & STATUS_MASK;
  if (!(nearestPacked & FINE_CELL_OUTPUT) || status === STATUS_OUTSIDE) return { elevationM: null, status: 'outside-domain', interpolated: false };
  if (status !== STATUS_VALID) return { elevationM: null, status: 'unavailable', interpolated: false };
  const interpolated = !missing && plan.contributors.length > 1;
  return { elevationM: interpolated ? blended : nearestM, status: 'valid', interpolated };
}

/**
 * Cells of `cellBytes` bytes as byte planes: byte 0 of every cell, then byte 1 of every cell, and
 * so on. Neighbouring cells share their high bytes and flags, so planes compress far better on the wire.
 */
export function toBytePlanes(cells: Uint8Array, cellBytes: number): Uint8Array {
  const count = cells.length / cellBytes, out = new Uint8Array(cells.length);
  if (!Number.isInteger(count)) throw new RangeError('Chunk is not a whole number of cells');
  for (let b = 0; b < cellBytes; b++) for (let i = 0, o = b * count; i < count; i++) out[o + i] = cells[i * cellBytes + b]!;
  return out;
}

/** The inverse of `toBytePlanes`: cells of `cellBytes` bytes, interleaved. */
export function fromBytePlanes(planes: Uint8Array, cellBytes: number): Uint8Array {
  return interleavePlanes(planes, cellBytes, new Uint8Array(planes.length));
}

let scratch = new Uint8Array(0);

/**
 * `fromBytePlanes` in place, through a shared scratch buffer, so a cached chunk is not held twice.
 * Call it once per buffer: a second call would scramble the cells.
 */
export function interleaveBytePlanesInPlace(bytes: Uint8Array, cellBytes: number): Uint8Array {
  if (scratch.length < bytes.length) scratch = new Uint8Array(bytes.length);
  const planes = scratch.subarray(0, bytes.length);
  planes.set(bytes);
  return interleavePlanes(planes, cellBytes, bytes);
}

function interleavePlanes(planes: Uint8Array, cellBytes: number, out: Uint8Array): Uint8Array {
  const count = planes.length / cellBytes;
  if (!Number.isInteger(count)) throw new RangeError('Chunk is not a whole number of cells');
  for (let b = 0; b < cellBytes; b++) for (let i = 0, o = b * count; i < count; i++) out[i * cellBytes + b] = planes[o + i]!;
  return out;
}

export const encodeLift = (metres: number): number => {
  const stored = Math.round(metres) + LIFT_VALUE_OFFSET;
  if (!Number.isFinite(metres) || stored < 0 || stored > 0xffff) throw new RangeError(`Lift ${metres} m is outside the stored range`);
  return stored;
};
export const decodeLift = (stored: number): number => stored - LIFT_VALUE_OFFSET;

/**
 * Rendered wind lattice encoding shared by the client preparation and the GL uploader: ±100 m/s about
 * 128, so calm air is exactly 0.
 */
export const encodeWindByte = (v: number): number => Math.max(1, Math.min(255, 128 + Math.round(v / 100 * 127)));

const pop8 = (v: number): number => {
  v -= (v >>> 1) & 0x55;
  v = (v & 0x33) + ((v >>> 2) & 0x33);
  return (v + (v >>> 4)) & 0x0f;
};

export interface TileMask {
  readonly count: number;
  readonly total: number;
  slot(tile: number): number;
}

export function encodeTileMask(present: Uint8Array, totalTiles: number): string | undefined {
  const expectedBytes = Math.ceil(totalTiles / 8);
  if (!Number.isSafeInteger(totalTiles) || totalTiles < 1 || present.length !== expectedBytes) throw new RangeError('Invalid tile mask length');
  const rem = totalTiles & 7;
  if (rem && (present[expectedBytes - 1]! >>> rem) !== 0) throw new RangeError('Invalid tile mask trailing bits');
  let count = 0;
  for (let i = 0; i < expectedBytes; i++) count += pop8(present[i]!);
  if (count === 0 || count === totalTiles) return undefined;
  let binary = '';
  for (let i = 0; i < expectedBytes; i++) binary += String.fromCharCode(present[i]!);
  return btoa(binary);
}

export function decodeTileMask(encoded: string | undefined, totalTiles: number): TileMask | null {
  if (!Number.isSafeInteger(totalTiles) || totalTiles < 1) throw new RangeError('Invalid tile mask total');
  if (encoded === undefined) return null;
  const expectedBytes = Math.ceil(totalTiles / 8);
  if (encoded.length !== Math.ceil(expectedBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error('Invalid tile mask encoding');
  const raw = atob(encoded);
  if (raw.length !== expectedBytes || btoa(raw) !== encoded) throw new Error('Noncanonical tile mask encoding');
  const bytes = new Uint8Array(expectedBytes), ranks = new Uint32Array(expectedBytes + 1);
  let count = 0;
  for (let i = 0; i < expectedBytes; i++) {
    const b = raw.charCodeAt(i);
    bytes[i] = b; ranks[i] = count; count += pop8(b);
  }
  ranks[expectedBytes] = count;
  const rem = totalTiles & 7;
  if ((rem && (bytes[expectedBytes - 1]! >>> rem) !== 0) || count < 1 || count >= totalTiles) throw new Error('Invalid tile mask bit count');
  return {
    count,
    total: totalTiles,
    slot(tile: number): number {
      if (!Number.isSafeInteger(tile) || tile < 0 || tile >= totalTiles) return -1;
      const b = bytes[tile >> 3]!, bit = 1 << (tile & 7);
      return (b & bit) === 0 ? -1 : ranks[tile >> 3]! + pop8(b & (bit - 1));
    }
  };
}

export function windLayout(width: number, height: number, size: number, levels?: number, storedCount?: number) {
  const total = Math.ceil(width / size) * Math.ceil(height / size), count = storedCount ?? total;
  const chunkBytes = levels === undefined ? size ** 2 * WIND_FINE_CELL_BYTES : WIND_HEADER_BYTES + size ** 2 * windColumnBytes(levels);
  return { total, count, chunkBytes, pages: Math.ceil(count / WIND_INDEX_ENTRIES), pageCount: (page: number) => Math.min(WIND_INDEX_ENTRIES, count - page * WIND_INDEX_ENTRIES) };
}

const digest = z.string().check(z.regex(/^[a-f0-9]{64}$/));
const tileMaskString = z.string().check(z.minLength(4), z.maxLength(8192));
const shard = z.strictObject({ sha256: digest, bytes: z.number().check(z.int(), z.positive(), z.lte(256 * 1024 * 1024)), indexSha256: digest, count: z.number().check(z.int(), z.positive(), z.lte(WIND_INDEX_ENTRIES)) });
export const windDataSchema = /* @__PURE__ */ (() => {
  const reference = z.strictObject({ sha256: digest, bytes: z.number().check(z.int(), z.positive(), z.lte(WIND_FRAME_LIMIT)) });
  return z.strictObject({ version: z.literal(1), model: z.string(), buildId: z.string(),
    frames: z.array(z.strictObject({ id: z.string().check(z.regex(/^[A-Za-z0-9_-]{1,128}$/)), ...reference.shape })).check(z.minLength(1), z.maxLength(MAX_WIND_FRAMES)),
    /** Shared frame layout object, or `heterogeneous` when frames differ. */
    layout: z.union([reference, z.literal('heterogeneous')])
  });
})();
/** Descriptor fields shared by every frame of a build, with shards described by `shardSchema`. */
const frameShape = <S extends z.ZodMiniType>(shardSchema: S) => ({ version: z.union(WIND_FRAME_VERSIONS.map(version => z.literal(version))), levels: z.number().check(z.int(), z.gte(1), z.lte(MAX_WIND_LEVELS)),
  tileSize: z.number().check(z.int(), z.gte(1), z.lte(MAX_WIND_TILE_SIZE)), fineTileSize: z.literal(WIND_FINE_TILE_SIZE),
  windMask: z.optional(z.string().check(z.minLength(4), z.maxLength(8192))), fineMask: z.optional(z.string().check(z.minLength(4), z.maxLength(8192))),
  wind: z.array(shardSchema).check(z.minLength(1), z.maxLength(WIND_FRAME_MAX_PAGES)), fine: z.array(shardSchema).check(z.minLength(1), z.maxLength(WIND_FRAME_MAX_PAGES)),
  overview: z.optional(z.array(z.strictObject({ stride: z.number().check(z.int(), z.gte(2), z.lte(65536)), shards: z.array(shardSchema).check(z.minLength(1), z.maxLength(WIND_FRAME_MAX_PAGES)) })).check(z.maxLength(16))),
  lift: z.array(z.strictObject({ stride: z.number().check(z.int(), z.gte(2), z.lte(65536)), mask: z.optional(z.string().check(z.minLength(4), z.maxLength(8192))),
    shards: z.array(shardSchema).check(z.minLength(1), z.maxLength(WIND_FRAME_MAX_PAGES)) })).check(z.minLength(1), z.maxLength(16)),
  /**
   * Scalar layers on the native grid, each a pyramid from stride 1 (native cells) with
   * stored = round(value × scale) + offset as uint16 and a flags byte per cell, in byte planes.
   * One chunk kind per layer holds every level's stored tiles, level after level, so a field
   * costs a page or two of objects rather than one per level.
   */
  fields: z.optional(z.array(z.strictObject({ layer: z.string().check(z.regex(/^[a-z][a-z0-9-]{0,62}[a-z0-9]$/)), scale: z.number().check(z.positive(), z.lte(1e6)), offset: z.number().check(z.int(), z.gte(0), z.lte(0xffff)),
    levels: z.array(z.strictObject({ stride: z.number().check(z.int(), z.gte(1), z.lte(65536)), mask: z.optional(tileMaskString) })).check(z.minLength(1), z.maxLength(17)),
    shards: z.array(shardSchema).check(z.minLength(1), z.maxLength(WIND_FRAME_MAX_PAGES)) })).check(z.maxLength(MAX_FRAME_FIELDS)))
});
const { version, ...frameRest } = frameShape(shard);
export const windFrameSchema = z.strictObject({ version, frame: z.string(), ...frameRest });
/**
 * A build's frame layout: every frame descriptor with its frame id and checksums removed, served
 * once per build when all frames match. Clients plan chunk requests from it; the API still checks
 * every chunk against its frame's checksums.
 */
export const frameLayoutSchema = z.strictObject(frameShape(z.pick(shard, { bytes: true, count: true })));
export type WindFrame = z.infer<typeof windFrameSchema>;
export type FrameLayout = z.infer<typeof frameLayoutSchema>;

export function parseWindFrame(bytes: Uint8Array): WindFrame {
  if (bytes.byteLength > WIND_FRAME_LIMIT) throw new ResourceLimitError('Wind frame exceeds byte budget');
  return windFrameSchema.parse(parseBoundedJson(bytes));
}

export function parseFrameLayout(bytes: Uint8Array): FrameLayout {
  if (bytes.byteLength > WIND_FRAME_LIMIT) throw new ResourceLimitError('Wind layout exceeds byte budget');
  return frameLayoutSchema.parse(parseBoundedJson(bytes));
}

/** `frame` without its frame id and checksums. Frames of a build with equal layouts serialize to equal JSON. */
export function windFrameLayout(frame: WindFrame): FrameLayout {
  const shards = (list: WindFrame['wind']) => list.map(({ bytes, count }) => ({ bytes, count }));
  const { frame: _id, wind, fine, overview, lift, fields, ...rest } = frame;
  return {
    ...rest, wind: shards(wind), fine: shards(fine),
    ...(overview ? { overview: overview.map(level => ({ ...level, shards: shards(level.shards) })) } : {}),
    lift: lift.map(level => ({ ...level, shards: shards(level.shards) })),
    ...(fields ? { fields: fields.map(field => ({ ...field, shards: shards(field.shards) })) } : {})
  };
}

/** Bind chunk and shard sizes to the publication's native and fine grids. */
export function assertWindFrameLayout(frame: FrameLayout, grids: { native: Pick<Grid, 'width' | 'height'>; fine: Pick<Grid, 'width' | 'height'> }): void {
  for (const kind of ['wind', 'fine'] as const) {
    const grid = kind === 'wind' ? grids.native : grids.fine;
    const size = kind === 'wind' ? frame.tileSize : frame.fineTileSize;
    const total = Math.ceil(grid.width / size) * Math.ceil(grid.height / size);
    if (!Number.isSafeInteger(total) || total < 1) throw new Error('Wind layout mismatch');
    const mask = decodeTileMask(kind === 'wind' ? frame.windMask : frame.fineMask, total);
    const { count, chunkBytes, pages, pageCount } = windLayout(grid.width, grid.height, size, kind === 'wind' ? frame.levels : undefined, mask?.count);
    if (!Number.isSafeInteger(count) || count < 1 || chunkBytes > WIND_CHUNK_LIMIT || frame[kind].length !== pages) throw new Error('Wind layout mismatch');
    for (const [page, shard] of frame[kind].entries()) {
      const expected = pageCount(page);
      if (shard.count !== expected || shard.bytes !== expected * chunkBytes) throw new Error('Wind shard layout mismatch');
    }
  }
  let previous = 1;
  for (const level of frame.overview ?? []) {
    if (level.stride !== previous * 2) throw new Error('Wind overview stride mismatch');
    previous = level.stride;
    const layout = windOverviewLayout(grids.native, level.stride);
    if (level.shards.length !== layout.pages || layout.chunkBytes > WIND_CHUNK_LIMIT) throw new Error('Wind overview layout mismatch');
    for (const [page, shard] of level.shards.entries()) {
      const expected = layout.pageCount(page);
      if (shard.count !== expected || shard.bytes !== expected * layout.chunkBytes) throw new Error('Wind overview shard layout mismatch');
    }
  }
  const fieldStrideList = fieldStrides(grids.native), layers = new Set<string>();
  for (const field of frame.fields ?? []) {
    if (layers.has(field.layer)) throw new Error('Duplicate scalar field');
    layers.add(field.layer);
    if (field.levels.length !== fieldStrideList.length || field.levels.some((level, index) => level.stride !== fieldStrideList[index])) throw new Error('Scalar field stride mismatch');
    const count = fieldLevelOffsets(grids.native, field.levels).at(-1)!;
    if (field.shards.length !== Math.ceil(count / WIND_INDEX_ENTRIES)) throw new Error('Scalar field layout mismatch');
    for (const [page, shard] of field.shards.entries()) {
      const expected = Math.min(WIND_INDEX_ENTRIES, count - page * WIND_INDEX_ENTRIES);
      if (shard.count !== expected || shard.bytes !== expected * FIELD_CHUNK_BYTES) throw new Error('Scalar field shard layout mismatch');
    }
  }
  const strides = liftOverviewStrides(grids.fine);
  if (frame.lift.length !== strides.length || frame.lift.some((level, index) => level.stride !== strides[index])) throw new Error('Lift overview stride mismatch');
  for (const level of frame.lift) {
    // Level 2 tiles are the fine tiles, so level 2 reuses the fine mask and never carries its own.
    if (level.stride === 2 && level.mask !== undefined) throw new Error('Lift overview mask mismatch');
    const total = liftOverviewLayout(grids.fine, level.stride).total;
    const mask = level.stride === 2 ? frame.fineMask : level.mask;
    const layout = liftOverviewLayout(grids.fine, level.stride, decodeTileMask(mask, total)?.count);
    if (level.shards.length !== layout.pages) throw new Error('Lift overview layout mismatch');
    for (const [page, shard] of level.shards.entries()) {
      const expected = layout.pageCount(page);
      if (shard.count !== expected || shard.bytes !== expected * layout.chunkBytes) throw new Error('Lift overview shard layout mismatch');
    }
  }
}

/** Lift pyramid level `stride`: tiles of 32×32 cells, each covering stride×stride fine cells (aggregated 2×2 per level). */
export function liftOverviewLayout(fine: Pick<Grid, 'width' | 'height'>, stride: number, storedCount?: number) {
  const width = Math.ceil(fine.width / stride), height = Math.ceil(fine.height / stride);
  const columns = Math.ceil(width / LIFT_OVERVIEW_TILE_SIZE), rows = Math.ceil(height / LIFT_OVERVIEW_TILE_SIZE), total = columns * rows, count = storedCount ?? total;
  return { width, height, columns, rows, total, count, chunkBytes: LIFT_OVERVIEW_TILE_SIZE ** 2 * LIFT_OVERVIEW_CELL_BYTES, pages: Math.ceil(count / WIND_INDEX_ENTRIES), pageCount: (page: number) => Math.min(WIND_INDEX_ENTRIES, count - page * WIND_INDEX_ENTRIES) };
}

/** Scalar field level `stride` on the native grid: tiles of 64×64 cells, each cell covering stride×stride native cells. */
export function fieldLayout(native: Pick<Grid, 'width' | 'height'>, stride: number, storedCount?: number) {
  const width = Math.ceil(native.width / stride), height = Math.ceil(native.height / stride);
  const columns = Math.ceil(width / FIELD_TILE_SIZE), rows = Math.ceil(height / FIELD_TILE_SIZE), total = columns * rows, count = storedCount ?? total;
  return { width, height, columns, rows, total, count, chunkBytes: FIELD_CHUNK_BYTES, pages: Math.ceil(count / WIND_INDEX_ENTRIES), pageCount: (page: number) => Math.min(WIND_INDEX_ENTRIES, count - page * WIND_INDEX_ENTRIES) };
}

/** First chunk id of each field level, and the chunk count after the last level. */
export function fieldLevelOffsets(native: Pick<Grid, 'width' | 'height'>, levels: ReadonlyArray<{ stride: number; mask?: string }>): number[] {
  const offsets = [0];
  for (const level of levels) {
    const total = fieldLayout(native, level.stride).total;
    offsets.push(offsets.at(-1)! + (decodeTileMask(level.mask, total)?.count ?? total));
  }
  return offsets;
}

/** Doubling scalar field strides from 1. The last level fits in one tile. */
export function fieldStrides(native: Pick<Grid, 'width' | 'height'>): number[] {
  const strides: number[] = [];
  for (let stride = 1; strides.length < 17; stride *= 2) {
    strides.push(stride);
    const { width, height } = fieldLayout(native, stride);
    if (Math.max(width, height) <= FIELD_TILE_SIZE) return strides;
  }
  return strides;
}

/** Doubling lift strides from 2. The last level fits in one tile. */
export function liftOverviewStrides(fine: Pick<Grid, 'width' | 'height'>): number[] {
  const strides: number[] = [];
  for (let stride = 2; strides.length < 16; stride *= 2) {
    strides.push(stride);
    const { width, height } = liftOverviewLayout(fine, stride);
    if (Math.max(width, height) <= LIFT_OVERVIEW_TILE_SIZE) return strides;
  }
  return strides;
}

// Status codes as in `layers.ts` (`STATUS_VALID`, `STATUS_UNAVAILABLE`), which this module does not import.
const OVERVIEW_VALID = 0, OVERVIEW_UNAVAILABLE = 2;

/** Mode index for a wind height and altitude reference, or -1 when the overview does not carry it. */
export function overviewMode(height: 'surface' | 'lift' | number, reference: 'agl' | 'msl' = 'agl'): number {
  if (height === 'surface') return 0;
  if (height === 'lift') return WIND_LIFT_MODE;
  if (reference === 'msl') {
    const index = (WIND_MSL_HEIGHTS as readonly number[]).indexOf(height);
    return index < 0 ? -1 : WIND_LIFT_MODE + 1 + index;
  }
  const index = (WIND_HEIGHTS as readonly number[]).indexOf(height);
  return index < 0 ? -1 : index + 1;
}

/** Chunk id of `tile` for `mode` inside one overview level of `tiles` tiles. Tiles of one mode are consecutive. */
export const overviewChunkId = (mode: number, tile: number, tiles: number): number => mode * tiles + tile;

/** One overview chunk from per-cell u, v (m/s) and status. A valid value the int16 cannot hold is stored as unavailable. */
export function encodeOverviewMode(u: ArrayLike<number>, v: ArrayLike<number>, status: ArrayLike<number>): Uint8Array {
  if (u.length !== WIND_OVERVIEW_CELLS || v.length !== WIND_OVERVIEW_CELLS || status.length !== WIND_OVERVIEW_CELLS) throw new RangeError('Invalid overview mode size');
  const out = new Uint8Array(WIND_OVERVIEW_CHUNK_BYTES), view = new DataView(out.buffer);
  for (let i = 0; i < WIND_OVERVIEW_CELLS; i++) {
    let state = status[i]!;
    if (!Number.isInteger(state) || state < 0 || state > 3) throw new RangeError('Invalid overview status');
    if (state === OVERVIEW_VALID) {
      const su = Math.round(u[i]! * WIND_SPEED_SCALE), sv = Math.round(v[i]! * WIND_SPEED_SCALE);
      if (!Number.isFinite(su) || !Number.isFinite(sv) || Math.abs(su) > 32767 || Math.abs(sv) > 32767) state = OVERVIEW_UNAVAILABLE;
      else { view.setInt16(i * 2, su, true); view.setInt16(WIND_OVERVIEW_CELLS * 2 + i * 2, sv, true); }
    }
    out[WIND_OVERVIEW_CELLS * 4 + i] = state;
  }
  return out;
}

/** Checks one overview chunk: its size, each status, and zero vectors on cells that are not valid. */
export function validateOverviewMode(bytes: Uint8Array): DataView {
  if (bytes.length !== WIND_OVERVIEW_CHUNK_BYTES) throw new Error('Invalid numeric overview size');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < WIND_OVERVIEW_CELLS; i++) {
    const status = bytes[WIND_OVERVIEW_CELLS * 4 + i]!;
    if (status > 3 || (status !== OVERVIEW_VALID && (view.getInt16(i * 2, true) !== 0 || view.getInt16(WIND_OVERVIEW_CELLS * 2 + i * 2, true) !== 0))) throw new Error('Invalid numeric overview');
    if (status === OVERVIEW_VALID && (view.getInt16(i * 2, true) === -32768 || view.getInt16(WIND_OVERVIEW_CELLS * 2 + i * 2, true) === -32768)) throw new Error('Invalid numeric overview');
  }
  return view;
}

/** Wind of cell `cell` in a validated overview chunk, in m/s, and its status. */
export const overviewU = (view: DataView, cell: number): number => view.getInt16(cell * 2, true) / WIND_SPEED_SCALE;
export const overviewV = (view: DataView, cell: number): number => view.getInt16(WIND_OVERVIEW_CELLS * 2 + cell * 2, true) / WIND_SPEED_SCALE;
export const overviewStatus = (view: DataView, cell: number): number => view.getUint8(WIND_OVERVIEW_CELLS * 4 + cell);

/** Overview level `stride`: `tiles` tiles of 32×32 cells, published as `count` = tiles × modes chunks. */
export function windOverviewLayout(grid: Pick<Grid, 'width' | 'height'>, stride: number) {
  const width = Math.ceil(grid.width / stride), height = Math.ceil(grid.height / stride), modes = WIND_OVERVIEW_MODES;
  const tiles = Math.ceil(width / WIND_OVERVIEW_TILE_SIZE) * Math.ceil(height / WIND_OVERVIEW_TILE_SIZE), count = tiles * modes;
  return { width, height, tiles, modes, count, chunkBytes: WIND_OVERVIEW_CHUNK_BYTES, pages: Math.ceil(count / WIND_INDEX_ENTRIES), pageCount: (page: number) => Math.min(WIND_INDEX_ENTRIES, count - page * WIND_INDEX_ENTRIES) };
}

/** Doubling overview strides. The last level fits in one chunk. */
export function overviewStrides(grid: Pick<Grid, 'width' | 'height'>): number[] {
  const strides: number[] = [];
  for (let stride = 2; strides.length < 16; stride *= 2) {
    strides.push(stride);
    const { width, height } = windOverviewLayout(grid, stride);
    if (Math.max(width, height) <= WIND_OVERVIEW_TILE_SIZE) return strides;
  }
  return strides;
}

export function windFrameParts(frame: WindFrame): Array<{ kind: string; shards: WindFrame['wind'] }> {
  return [{ kind: 'wind', shards: frame.wind }, { kind: 'fine', shards: frame.fine }, ...(frame.overview ?? []).map(level => ({ kind: `overview-${level.stride}`, shards: level.shards })),
    ...frame.lift.map(level => ({ kind: `lift-${level.stride}`, shards: level.shards })),
    ...(frame.fields ?? []).map(field => ({ kind: fieldKind(field.layer), shards: field.shards }))];
}
