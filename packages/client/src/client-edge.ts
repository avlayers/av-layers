import { gridSpacingM, prepareGridGeometry, type Grid, type GridGeometry } from '@av/contracts/geometry';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import type { ForecastSurfaceV5 } from '@av/contracts/publication';
import { STAR_RATING_PARAMETERS } from '@av/soaring/parameters';
import type { GeoPoint, PinnedBuild } from './client-types.ts';
import { NEST_EDGE_MASKS } from './edge-masks.ts';

// Where a point's storm search reaches its grid's edge (docs/science.md#grid-edge). Loaded on its own, with the nests'
// inlined masks, by the views that read a check model.

/** The writer's storm ring and dilation reach (`rateStarGrid`). */
const RING_M = Math.max(STAR_RATING_PARAMETERS.stormRingRadiusM, STAR_RATING_PARAMETERS.stormDilationRadiusM);
/** Grids up to this spacing resolve convection: the writer reads a storm source's rain as the wettest cell within `rainRadiusM` (`starRatingModel`). */
const RESOLVING_SPACING_M = 4500;

/** A grid's active cells, one bit per cell from bit 0, row-major (a coverage's `output.bin`); null where every on-grid cell is active. */
type ActiveCells = Uint8Array | null;
interface EdgeGrid { readonly grid: Grid; readonly geometry: GridGeometry; readonly active: ActiveCells }

/**
 * Whether the storm search at cell (`x`, `y`) meets an off-grid or inactive cell within the ring radius plus one cell:
 * the writer's ring (at least the adjacent cells), reached from one cell further out. On a convection-resolving grid
 * the ring's sources read rain from their own neighbourhood (`rainRadiusM`, at least the adjacent cells), so the reach
 * grows by that. A grid that wraps longitude never ends in x.
 */
export function cellEdge({ grid, geometry, active }: EdgeGrid, x: number, y: number): boolean {
  const { width, height, wrapLongitude } = grid;
  const at = geometry.gridToGeographic(x, y), metrics = at && geometry.rotationAndMetrics(at.lat, at.lon);
  if (!metrics) return true;
  const sx = metrics.metersPerColumn, sy = metrics.metersPerRow;
  const reachM = RING_M + (gridSpacingM(grid) <= RESOLVING_SPACING_M ? Math.max(STAR_RATING_PARAMETERS.rainRadiusM, Math.hypot(sx, sy)) : 0);
  // The ring grown by one cell: each offset one cell nearer, and the adjacent cells' neighbours on grids coarser than the radius.
  const reach = (cells: number, m: number) => (Math.max(0, Math.abs(cells) - 1) * m) ** 2;
  const inside = (dx: number, dy: number) => reach(dx, sx) + reach(dy, sy) <= reachM ** 2 || Math.abs(dx) <= 2 && Math.abs(dy) <= 2;
  // Off the grid, the nearest cell out is straight across a side.
  const outY = Math.min(y + 1, height - y), outX = wrapLongitude ? Infinity : Math.min(x + 1, width - x);
  if (inside(0, outY) || inside(outX, 0)) return true;
  if (!active) return false;
  const rx = Math.max(1, Math.floor(reachM / sx)) + 1, ry = Math.max(1, Math.floor(reachM / sy)) + 1;
  for (let dy = -ry; dy <= ry; dy++) for (let dx = -rx; dx <= rx; dx++) {
    if (!inside(dx, dy)) continue;
    const cell = (y + dy) * width + (wrapLongitude ? ((x + dx) % width + width) % width : x + dx);
    if (!(active[cell >> 3]! & 1 << (cell & 7))) return true;
  }
  return false;
}

/** The cell `point` reads (nearest, as `/samples` reads the stars), or null off the grid. */
export function nearestCell({ grid, geometry }: Pick<EdgeGrid, 'grid' | 'geometry'>, point: GeoPoint): readonly [number, number] | null {
  const at = geometry.geographicToGrid(point.lat, point.lon);
  if (!at) return null;
  const y = Math.round(at.y), x = grid.wrapLongitude ? (Math.round(at.x) % grid.width + grid.width) % grid.width : Math.round(at.x);
  return x >= 0 && x < grid.width && y >= 0 && y < grid.height ? [x, y] : null;
}

/**
 * An inlined mask's bits for `cells` cells: base64 of alternating clear and set run lengths, clear first, each a
 * little-endian base-128 varint. Decoded once per mask.
 * @internal Exported for the generator's round-trip test.
 */
export function maskBits(runs: string, cells: number): Uint8Array {
  let bits = decoded.get(runs);
  if (bits) return bits;
  bits = new Uint8Array(Math.ceil(cells / 8));
  const text = atob(runs);
  for (let k = 0, cell = 0, set = false; k < text.length; set = !set) {
    let run = 0, scale = 1, byte;
    do { byte = text.charCodeAt(k++); run += (byte & 127) * scale; scale *= 128; } while (byte & 128);
    if (set) for (const end = Math.min(cells, cell + run); cell < end; cell++) bits[cell >> 3]! |= 1 << (cell & 7);
    else cell += run;
  }
  decoded.set(runs, bits);
  return bits;
}
const decoded = new Map<string, Uint8Array>();
const geometries = new WeakMap<Grid, GridGeometry>();
function geometryOf(grid: Grid): GridGeometry {
  let geometry = geometries.get(grid);
  if (!geometry) geometries.set(grid, geometry = prepareGridGeometry(grid));
  return geometry;
}

/** Each surface's edge test, once: a cell's answer is kept (0 unknown, 1 clear, 2 edge) on a masked grid. */
const tests = new WeakMap<ForecastSurfaceV5, ((point: GeoPoint) => boolean) | null>();
function surfaceEdge(build: PinnedBuild): ((point: GeoPoint) => boolean) | null {
  const surface = build.manifest.surfaces.find(item => item.kind === 'native');
  if (!surface) return null;
  let test = tests.get(surface);
  if (test !== undefined) return test;
  test = null;
  try {
    const option = MODEL_OPTIONS.find(item => item.modelId === build.manifest.model);
    const nest = option && 'checkModel' in option ? NEST_EDGE_MASKS.find(mask => mask.coverageId === surface.coverage.id && mask.gridHash === surface.coverage.gridHash) : undefined;
    // A nest whose mask this client does not hold has no test: every point is at its edge.
    if (!option || !('checkModel' in option) || nest) {
      const edge: EdgeGrid = { grid: surface.grid, geometry: geometryOf(surface.grid), active: nest ? maskBits(nest.active, surface.grid.width * surface.grid.height) : null };
      const known = edge.active ? new Uint8Array(surface.grid.width * surface.grid.height) : null;
      test = point => {
        const cell = nearestCell(edge, point);
        if (!cell) return true;
        const index = cell[1] * surface.grid.width + cell[0];
        if (known?.[index]) return known[index] === 2;
        const result = cellEdge(edge, cell[0], cell[1]);
        if (known) known[index] = result ? 2 : 1;
        return result;
      };
    }
  } catch { test = null; }
  tests.set(surface, test);
  return test;
}

/**
 * Whether the storm search at `point` on `build` reaches the edge of its grid or, on a nest with a check model, of its
 * coverage. True off the grid, and everywhere on a nest whose coverage id and grid hash differ from the inlined mask.
 * @public PR C's check-model reader is its caller.
 */
export function stormSearchEdge(build: PinnedBuild, point: GeoPoint): boolean {
  return surfaceEdge(build)?.(point) ?? true;
}

/**
 * Whether the check model's own point is at its edge at `point` on the nest `build` (the generated bitmap). True off
 * the nest, and wherever either build's coverage id or grid hash differs from the bitmap's key.
 * @public PR C's check-model reader is its caller.
 */
export function checkPointEdge(build: PinnedBuild, check: PinnedBuild, point: GeoPoint): boolean {
  const nest = build.manifest.surfaces.find(item => item.kind === 'native'), other = check.manifest.surfaces.find(item => item.kind === 'native');
  const mask = nest && other && NEST_EDGE_MASKS.find(item => item.coverageId === nest.coverage.id && item.gridHash === nest.coverage.gridHash
    && item.checkCoverageId === other.coverage.id && item.checkGridHash === other.coverage.gridHash);
  if (!mask) return true;
  let cell: readonly [number, number] | null;
  try { cell = nearestCell({ grid: nest.grid, geometry: geometryOf(nest.grid) }, point); } catch { return true; }
  if (!cell) return true;
  const index = cell[1] * nest.grid.width + cell[0];
  return !!(maskBits(mask.checkEdge, nest.grid.width * nest.grid.height)[index >> 3]! & 1 << (index & 7));
}
