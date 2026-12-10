import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { coverageIndices, matchesFrameIntervals, sourceIntervalHours, type ModelDefinition } from '@av/contracts';
import { validateNormalizedFrame } from '@av/forecast';
import { loadCoverage } from './coverage.js';
import { forecastFrame } from './frame-build.js';
import type { ForecastProvider } from './provider.js';

type ProofOptions = Omit<Parameters<ForecastProvider['open']>[0], 'activeIndices' | 'cacheDir'> & { cacheDir?: string; hours?: readonly number[] };

/**
 * Verify every required source field at one public cell through the normal session boundary, for the configured
 * frame `hours` (default: the sixth frame), each against its own source interval (`sourceIntervalHours`).
 */
export async function proveForecastInputs(product: ModelDefinition, provider: ForecastProvider, options: ProofOptions) {
  const { hours = [product.frameHours[Math.min(5, product.frameHours.length - 1)]!], ...open } = options;
  if (!hours.length || hours.some(hour => !product.frameHours.includes(hour))) throw new Error(`Input proof hours must be configured frame hours of ${product.modelId}`);
  const indices = coverageIndices(await loadCoverage(product)).output;
  if (!indices.length) throw new Error('Input proof requires public coverage');
  const active = Uint32Array.of(indices[0]!);
  const session = await provider.open({ ...open, activeIndices: active, cacheDir: open.cacheDir ?? join(tmpdir(), 'av-input-proof', product.modelId) });
  try {
    const proofs = [];
    for (const hour of hours) {
      const frame = await session.acquire(hour);
      validateNormalizedFrame(frame, active, product.grid, provider.maxLevels, product.layers, product.capabilities.verticalCoordinate);
      if (!matchesFrameIntervals(frame.intervals, forecastFrame(frame.cycle, hour, sourceIntervalHours(product, hour)), product.layers.includes('precip-rate'))) throw new Error(`Input proof interval mismatch at hour ${hour}`);
      proofs.push({ schemaVersion: 1, model: product.modelId, cycle: frame.cycle, hour, validAt: frame.validAt,
        grid: frame.grid, activeIndices: [...active], layers: product.layers, intervals: frame.intervals,
        transport: structuredClone(session.stats), receipt: frame.receipt });
    }
    return proofs;
  } finally { await session.close(); }
}
