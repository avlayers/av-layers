import { canonicalGridJson, encodeSparseCoverage, sparseCoverageFromDense, type SparseCoverage } from '@av/contracts';
import { sha256 } from '../apps/batch/src/terrain/contract.js';

type TerrainTargetGrid = { kind: 'regular-latlon'; width: number; height: number; earthRadiusM: number; lon0: number; lat0: number; dx: number;
  dy: number; wrapLongitude: false };

/** The coverage descriptor bytes that sparse terrain preparation hashes into its identity. */
export function coverageDescriptor(grid: TerrainTargetGrid, coverage: SparseCoverage, bounds: readonly number[] = [0, 0, 1, 1]) {
  const sparse = encodeSparseCoverage(coverage);
  return Buffer.from(JSON.stringify({ version: 2, id: 'fixture', grid, gridHash: coverage.gridHash, bounds, policy: 'fixture', maxZoom: 0, supportHaloCells: 1,
    sampleLayout: { format: 'cell-major-block-shards-v1', blockSize: 16 },
    files: { sparse: { bytes: sparse.length, sha256: sha256(sparse) }, tiles: { bytes: 1, sha256: sha256(Uint8Array.of(1)) } } }));
}

/** A regular target grid with its sparse coverage and descriptor; every cell is an output cell unless `output` and `halo` bitmaps are given. */
export function sparseTerrainTarget(geometry: Pick<TerrainTargetGrid, 'width' | 'height' | 'lon0' | 'lat0' | 'dx' | 'dy'>,
  options: { output?: Uint8Array; halo?: Uint8Array; bounds?: readonly number[] } = {}) {
  const { width, height, lon0, lat0, dx, dy } = geometry;
  const grid: TerrainTargetGrid = { kind: 'regular-latlon', width, height, earthRadiusM: 6371229, lon0, lat0, dx, dy, wrapLongitude: false };
  const cells = grid.width * grid.height, gridHash = sha256(canonicalGridJson(grid));
  let output = options.output;
  if (!output) {
    output = new Uint8Array(Math.ceil(cells / 8)).fill(255);
    if (cells % 8) output[output.length - 1] = (1 << (cells % 8)) - 1;
  }
  const coverage = sparseCoverageFromDense({ width: grid.width, height: grid.height, wrapLongitude: false, gridHash, output,
    halo: options.halo ?? new Uint8Array(output.length) });
  return { grid, gridHash, coverage, coverageDescriptor: coverageDescriptor(grid, coverage, options.bounds) };
}
