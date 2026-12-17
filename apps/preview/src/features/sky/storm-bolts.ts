import { PRECIP_DRY_LIGHTNING, PRECIP_LIGHTNING, PRECIP_STORM, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT } from '@av/contracts/wind-data';
import { STATUS_MASK, STATUS_VALID } from '@av/contracts/layers';
import { gridSpacingM, normalizeLon, type Grid, type GridGeometry } from '@av/contracts/geometry';
import type { FieldMosaic } from '@av/client';
import { MIN_RAIN_MMH, type PrecipBounds } from './precip-field';

/** A storm texel of the rain field: its centre, rain (0 where the coarse rate is unavailable), grid node id and storm level. */
export interface StormCandidate { readonly lon: number; readonly lat: number; readonly rate: number; readonly id: number; readonly level: StormLevel }
/** `PRECIP_DRY_LIGHTNING` dry lightning, `PRECIP_STORM` a storm, `PRECIP_LIGHTNING` a storm with model lightning. */
type StormLevel = typeof PRECIP_DRY_LIGHTNING | typeof PRECIP_STORM | typeof PRECIP_LIGHTNING;

/**
 * Where bolts may sit: the storm candidates of one rain crop and the ground floor between bolts; `levelAt` reads the
 * storm level of the loaded texel under a point (0 off one) from `texels` storm texels `stride` grid cells a side.
 */
export interface StormBolts {
  readonly candidates: readonly StormCandidate[]; readonly floorM: number;
  readonly texels: number; readonly stride: number; levelAt(lat: number, lon: number): number;
}

/** The ground floor between bolts on fine grids. */
const BOLT_GROUND_M = 12_000;
/** The floor from zoom 9 (`BOLT_FILL_ZOOM`), or `floorM` when smaller: every 13 km ICON cell keeps its bolt up to about 41°, every GFS cell up to about 68°. */
export const BOLT_ZOOMED_M = 14_000;

/** The mosaic's storm texels inside `bounds` (map-data flag bits 2–3 at `PRECIP_DRY_LIGHTNING`, `PRECIP_STORM` or `PRECIP_LIGHTNING`). */
export function stormCandidates(mosaic: FieldMosaic, grid: Grid, geometry: GridGeometry, bounds: PrecipBounds): StormBolts {
  const { stride, width, originX, originY, flags, values } = mosaic, candidates: StormCandidate[] = [], levels = new Map<number, StormLevel>();
  const levelWidth = Math.ceil(grid.width / stride), offset = (stride - 1) / 2;
  for (let i = 0; i < flags.length; i++) {
    const level = (flags[i]! & PRECIP_STORM_MASK) >> PRECIP_STORM_SHIFT;
    if (level < PRECIP_DRY_LIGHTNING) continue;
    const nx = (originX + i % width) % levelWidth, ny = originY + Math.floor(i / width), id = ny * levelWidth + nx;
    if (levels.has(id)) continue;
    levels.set(id, level as StormLevel);
    const point = geometry.gridToGeographic(nx * stride + offset, ny * stride + offset);
    if (!point || point.lat < bounds.south || point.lat > bounds.north) continue;
    // Into the crop's own longitudes, which may run past ±180.
    const lon = ((point.lon - bounds.west) % 360 + 360) % 360 + bounds.west;
    if (lon > bounds.east) continue;
    const valid = (flags[i]! & STATUS_MASK) === STATUS_VALID, rate = valid ? (values[i]! - mosaic.offset) / mosaic.scale : 0;
    // A native wet-storm cell needs rain of its own (on fine grids the rule reads the wettest cell nearby); dry lightning and coarse cells may be dry.
    if (stride === 1 && level !== PRECIP_DRY_LIGHTNING && rate < MIN_RAIN_MMH) continue;
    candidates.push({ lon, lat: point.lat, rate, id, level: level as StormLevel });
  }
  const levelAt = (lat: number, lon: number): number => {
    const point = levels.size ? geometry.geographicToGrid(lat, normalizeLon(lon)) : null;
    if (!point) return 0;
    const nx = Math.round((point.x - offset) / stride), ny = Math.round((point.y - offset) / stride);
    // Off a non-wrapping grid's edge, not the next row's far end.
    if (ny < 0 || ny >= Math.ceil(grid.height / stride) || (!grid.wrapLongitude && (nx < 0 || nx >= levelWidth))) return 0;
    return levels.get(ny * levelWidth + (grid.wrapLongitude ? ((nx % levelWidth) + levelWidth) % levelWidth : nx)) ?? 0;
  };
  // Two grid lengths on the ground (12 km at least), so a coarse model never reads as single cells below zoom 9.
  return { candidates, floorM: Math.max(BOLT_GROUND_M, 2 * gridSpacingM(grid)), texels: levels.size, stride, levelAt };
}
