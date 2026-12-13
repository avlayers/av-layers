import { PRECIP_LIGHTNING, PRECIP_STORM, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT } from '@av/contracts/wind-data';
import { STATUS_MASK, STATUS_VALID } from '@av/contracts/layers';
import { gridSpacingM, type Grid, type GridGeometry } from '@av/contracts/geometry';
import type { FieldMosaic } from '@av/client';
import { MIN_RAIN_MMH, type PrecipBounds } from './precip-field';

/** A storm texel of the rain field: its centre, rain (0 where the coarse rate is unavailable), grid node id and storm level. */
export interface StormCandidate { readonly lon: number; readonly lat: number; readonly rate: number; readonly id: number; readonly level: StormLevel }
/** `PRECIP_STORM` a storm, `PRECIP_LIGHTNING` a storm with model lightning. */
type StormLevel = typeof PRECIP_STORM | typeof PRECIP_LIGHTNING;

/** Where bolts may sit: the storm candidates of one rain crop, and the ground floor between bolts. */
export interface StormBolts { readonly candidates: readonly StormCandidate[]; readonly floorM: number }

/** The ground floor between bolts on fine grids. */
const BOLT_GROUND_M = 12_000;
/** The floor from zoom 9 (`BOLT_FILL_ZOOM`), or `floorM` when smaller: every 13 km ICON cell keeps its bolt up to about 41°, every GFS cell up to about 68°. */
export const BOLT_ZOOMED_M = 14_000;

/** The mosaic's storm texels inside `bounds` (map-data flag bits 2–3 at `PRECIP_STORM` or `PRECIP_LIGHTNING`). */
export function stormCandidates(mosaic: FieldMosaic, grid: Grid, geometry: GridGeometry, bounds: PrecipBounds): StormBolts {
  const { stride, width, originX, originY, flags, values } = mosaic, candidates: StormCandidate[] = [], seen = new Set<number>();
  const levelWidth = Math.ceil(grid.width / stride), offset = (stride - 1) / 2;
  for (let i = 0; i < flags.length; i++) {
    const level = (flags[i]! & PRECIP_STORM_MASK) >> PRECIP_STORM_SHIFT;
    if (level < PRECIP_STORM) continue;
    const nx = (originX + i % width) % levelWidth, ny = originY + Math.floor(i / width), id = ny * levelWidth + nx;
    if (seen.has(id)) continue;
    seen.add(id);
    const point = geometry.gridToGeographic(nx * stride + offset, ny * stride + offset);
    if (!point || point.lat < bounds.south || point.lat > bounds.north) continue;
    // Into the crop's own longitudes, which may run past ±180.
    const lon = ((point.lon - bounds.west) % 360 + 360) % 360 + bounds.west;
    if (lon > bounds.east) continue;
    const valid = (flags[i]! & STATUS_MASK) === STATUS_VALID, rate = valid ? (values[i]! - mosaic.offset) / mosaic.scale : 0;
    // A native cell needs rain of its own (on fine grids the rule reads the wettest cell nearby); a coarse one may average dry.
    if (stride === 1 && rate < MIN_RAIN_MMH) continue;
    candidates.push({ lon, lat: point.lat, rate, id, level: level as StormLevel });
  }
  // Two grid lengths on the ground (12 km at least), so a coarse model never reads as single cells below zoom 9.
  return { candidates, floorM: Math.max(BOLT_GROUND_M, 2 * gridSpacingM(grid)) };
}
