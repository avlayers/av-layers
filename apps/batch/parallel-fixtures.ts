import { cpSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { vi } from 'vitest';
import { manifestV5Schema, planWholeDomainGrid, setBit, type CoverageMask, type ManifestV5, type ProductDefinition } from '@av/contracts';
import { INDEXED_PRODUCT } from '~tests/model-fixtures.js';
import { MemoryStorage } from '~tests/memory-storage.js';
import { fillTarget, normalizedFixtureFrame } from '../../scripts/fixtures/normalized-provider.js';
import { denseFixtureMask } from '../../scripts/fixtures/whole-domain.js';
import { seedTerrainCatalog } from '~tests/terrain-fixtures.js';
import { describeSparseCoverage } from './src/coverage.js';
import { nativeSparseMask } from './src/whole-domain/coverage.js';
import type { ForecastProvider } from './src/provider.js';

export const CYCLE = '2026-06-21T00:00:00.000Z';
export const product: ProductDefinition = {
  ...INDEXED_PRODUCT,
  modelId: 'parallel-fixture', id: 'parallel-fixture-recipe',
  source: { modelFamily: 'fixture-model', configurationId: 'parallel-fixture-provider', domainId: 'synthetic' },
  label: 'Parallel build fixture', attribution: 'Synthetic test data',
  coverageDescription: 'Synthetic grid spanning block and longitude-wrap boundaries',
  bounds: [-180, 70, 180, 72],
  grid: { kind: 'regular-latlon', width: 18, height: 3, earthRadiusM: 6371229, lon0: -180, lat0: 72, dx: 20, dy: -1, wrapLongitude: true },
  coverageId: 'parallel-fixture-coverage', maxNativeZoom: 0, terrainSubdivisionFactor: 2,
  frameHours: [2, 4, 6, 8], intervalHours: 2
};
const cellCount = product.grid.width * product.grid.height;
export const mask: CoverageMask = {
  grid: product.grid, bounds: product.bounds, maxZoom: 0,
  output: new Uint8Array(Math.ceil(cellCount / 8)),
  halo: new Uint8Array(Math.ceil(cellCount / 8)), tiles: Uint8Array.of(1)
};
for (let index = 0; index < cellCount - 1; index++) setBit(mask.output, index);
setBit(mask.halo, cellCount - 1);

export const twoFrameProduct = { ...product, frameHours: [2, 4] };

export function fineCoverage(configured: ProductDefinition = twoFrameProduct) {
  const { fine } = planWholeDomainGrid(configured.grid, configured.terrainSubdivisionFactor!);
  return nativeSparseMask(denseFixtureMask(configured, fine));
}

export function terrainFixture(configured: ProductDefinition = twoFrameProduct) {
  const storage = new MemoryStorage(), catalogRef = seedTerrainCatalog(storage), mask = fineCoverage(configured);
  return { storage, catalogRef, fine: { mask, ...describeSparseCoverage(mask, configured) } };
}

/** A worker needs the frozen plan and dependencies. Only finalization needs the outputs. */
export function copyFixture(root: string, out: string, planOnly = false) {
  cpSync(root, out, { recursive: true, filter: path => !planOnly || (path !== join(root, 'shards') && path !== join(root, 'builds')) });
  return out;
}

export function fixtureProvider(options: { failHour?: number; abort?: AbortController; returnedCycle?: string; beforeAcquire?: (hour: number) => Promise<void> } = {}) {
  const observed = { cycles: [] as (string | undefined)[], hours: [] as number[], closed: 0, sessions: 0, peakSessions: 0 };
  const close = vi.fn(async () => { observed.closed++; observed.sessions--; });
  const acquire = vi.fn();
  const open = vi.fn<ForecastProvider['open']>(async ({ cycle, activeIndices }) => {
    observed.cycles.push(cycle);
    observed.sessions++;
    observed.peakSessions = Math.max(observed.peakSessions, observed.sessions);
    return {
      cycle: options.returnedCycle ?? cycle ?? CYCLE,
      stats: { fixture: true, networkRequests: 0 },
      async acquire(hour, target) {
        acquire(hour);
        observed.hours.push(hour);
        await options.beforeAcquire?.(hour);
        if (hour === options.failHour) {
          options.abort?.abort(new Error('Fixture cancellation'));
          throw new Error('Fixture acquisition failure');
        }
        const frame = normalizedFixtureFrame(product.grid, activeIndices, cycle ?? CYCLE, hour, product.intervalHours);
        for (let index = 0; index < activeIndices.length; index++) {
          const elevation = activeIndices[index] * 2;
          frame.terrainM[index] += elevation;
          frame.temp2mK[index] += hour * 0.25;
          for (const heights of frame.hgtM) heights[index] += elevation;
        }
        frame.missing.temp[0][5] = 1;
        return fillTarget(frame, target);
      },
      close
    };
  });
  const provider: ForecastProvider = {
    id: product.source.configurationId, provider: 'Synthetic fixture', maxLevels: 3,
    open
  };
  return { provider, open, close, acquire, observed };
}

export async function readManifest(path: string): Promise<ManifestV5> {
  return manifestV5Schema.parse(JSON.parse(await readFile(path, 'utf8')));
}

/** Publication storage whose objects read as long settled, so cleanup may delete orphans. */
export const publicationStore = (): MemoryStorage => Object.assign(new MemoryStorage(), { clock: () => new Date(0) });
