import { HOUR_MS } from '@av/contracts/time';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { OFFLINE_PRODUCT } from '@av/contracts/fixture-product';
import type { CoverageMask } from '@av/contracts';
import { buildForecast } from '../apps/batch/src/build.js';
import { syntheticProvider } from './fixtures/normalized-provider.js';
import { denseFixtureMask, syntheticWholeDomain } from './fixtures/whole-domain.js';
import { previewBuild } from './sample-preview.js';

export async function generateOfflineFixture(out: string, now = Date.now(), frameHours?: readonly number[], base = OFFLINE_PRODUCT): Promise<string> {
  const product = frameHours ? { ...base, frameHours: [...frameHours] } : base;
  const cycle = new Date(Math.floor(now / HOUR_MS) * HOUR_MS).toISOString();
  const mask: CoverageMask = denseFixtureMask(product, product.grid);
  const provider = syntheticProvider(product.grid, { id: 'synthetic-offline', provider: 'SYNTHETIC offline fixture; not weather data', cycle,
    intervalHours: product.intervalHours, edit(frame, hour) {
      const field = (base: number) => ({ values: Float32Array.from(frame.activeIndices, index => base + hour * 0.5 + (index % product.grid.width) * 0.2), missing: new Uint8Array(frame.activeIndices.length) });
      const scalar = (at: (index: number) => number) => ({ values: Float32Array.from(frame.activeIndices, at), missing: new Uint8Array(frame.activeIndices.length) });
      frame.auxSurface = {
        u10mMps: field(4),
        v10mMps: field(2),
        cloudTotalPct: scalar(index => Math.min(100, 35 + (hour % 6) * 6 + (index % product.grid.width) * 4)),
        cloudLowPct: scalar(index => Math.min(100, 20 + (hour % 6) * 5 + (index % product.grid.width) * 3)),
        visibilityM: scalar(index => 2500 + (hour % 4) * 500 + (index % product.grid.width) * 600)
      };
      frame.auxLevels = { uWindMps: [field(6), field(9), field(12)], vWindMps: [field(3), field(5), field(7)] };
    } });
  return buildForecast({ out, product, mask, provider, wholeDomain: await syntheticWholeDomain(out, product), deriveOptions: { daylightOnly: false }, numericWind: true });
}

async function main(): Promise<void> {
  const { values } = parseArgs({ strict: true, allowPositionals: false, options: { out: { type: 'string' }, 'persist-to': { type: 'string' }, port: { type: 'string' }, 'generate-only': { type: 'boolean' }, 'seed-only': { type: 'boolean' }, reseed: { type: 'boolean' } } });
  const manifestPath = await generateOfflineFixture(resolve(values.out ?? 'output/offline-fixture'));
  console.log(`SYNTHETIC fixture: ${manifestPath}`);
  console.log('No model downloads. Test sample: latitude 40, longitude -100; first-frame rain = 2.75 mm/h.');
  if (values['generate-only']) return;
  const persistTo = resolve(values['persist-to'] ?? '.wrangler/fixture-state');
  await previewBuild({ manifestPath, persistTo, port: Number(values.port ?? 8787), fixture: true, seedOnly: values['seed-only'], reseed: values.reseed, trustedProduct: OFFLINE_PRODUCT });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(`dev: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; });
}
