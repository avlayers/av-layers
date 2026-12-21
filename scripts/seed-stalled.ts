import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { cp, readFile, writeFile } from 'node:fs/promises';
import { OFFLINE_PRODUCT } from '@av/contracts/fixture-product';
import { writeWindSeries } from '../apps/batch/src/wind-series.js';
import { MemoryStorage } from '../tests/memory-storage.js';
import { generateOfflineFixture } from './dev-fixture.js';
import { openLocalPreviewStore, seedLocalBuild } from './sample-preview.js';

// The ordinary fixture has two hours, one route block and no series.
const stalledProduct = { ...OFFLINE_PRODUCT, terrainSubdivisionFactor: 4, frameHours: Array.from({ length: 24 }, (_, i) => i + 1) };
const persistTo = resolve('.wrangler/stalled-state');
const manifestPath = await generateOfflineFixture(resolve('output/stalled-fixture'), Date.now(), undefined, stalledProduct);
const copy = new MemoryStorage();
const bucket = await openLocalPreviewStore(persistTo);
try {
  const { manifest, uploadedObjects } = await seedLocalBuild({ manifestPath, persistTo, reseed: true, trustedProduct: stalledProduct }, async () => ({
    ...bucket, async dispose() {}, async put(key, bytes, options) {
      copy.set(key, bytes);
      return bucket.put(key, bytes, options);
    }
  }));
  const series = await writeWindSeries(copy, manifest.model);
  if (series.status !== 'written') throw Error(series.reason);
  for (const [key, { bytes }] of copy.objects) {
    if (key.startsWith('series/')) await bucket.put(key, bytes, {
      httpMetadata: { contentType: 'application/octet-stream' }, customMetadata: { sha256: createHash('sha256').update(bytes).digest('hex') }
    });
  }
  console.log({ uploadedObjects, series });
} finally { await bucket.dispose(); }

// Count reservations at the point of admission in an ignored copy of the API.
const dir = 'apps/api/.wrangler/stalled';
await cp('apps/api/src', dir + '/src', { recursive: true });
const file = dir + '/src/resources.ts';
let source = await readFile(file, 'utf8');
for (const [charge, peak, total] of [
  ['reservedReadBytes += bytes;', 'peakRead', 'reservedReadBytes'],
  ['responseBytes += reserved;', 'peakResponse', 'responseBytes']
]) {
  if (source.split(charge).length !== 2) throw Error('Check reservation probe for ' + total);
  source = source.replace(charge, charge + ' ' + peak + ' = Math.max(' + peak + ', ' + total + ');');
}
await writeFile(file, source + `
let peakRead = 0, peakResponse = 0;
export const totals = () => ({ peakRead, peakResponse, reservedReadBytes, responseBytes });
`);
await writeFile(dir + '/worker.ts', `
import { createApp } from './src/index';
import { totals } from './src/resources';
const product = ${JSON.stringify(stalledProduct)};
const app = createApp({ products: { [product.modelId]: product } });
export default { fetch(req, env, ctx) {
  return new URL(req.url).pathname === '/reservations' ? Response.json(totals()) : app.fetch(req, env, ctx);
} };
`);
