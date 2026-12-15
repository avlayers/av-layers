import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { gridToGeographic, manifestV5Schema, profileResponseSchema, sampleResponseV5Schema } from '@av/contracts';
import { WIND_FRAME_VERSION } from '@av/contracts/wind-data';
import { buildForecast } from '../apps/batch/src/build.js';
import { createWrfZarrProvider } from '../apps/batch/src/wrf-zarr/provider.js';
import { WRF_ZARR_CYCLE, WRF_ZARR_FIXTURE } from './fixtures/wrf-zarr-product.js';
import { createWrfFixtureStore } from './fixtures/wrf-zarr-store.js';
import { denseFixtureMask, syntheticWholeDomain } from './fixtures/whole-domain.js';
import { seedLocalBuild } from './sample-preview.js';
import { okReader, startFixtureWorker } from '../tests/scripts-wrangler.js';
import contract from '../packages/contracts/schemas/wrf-zarr-v3.schema.json' with { type: 'json' };

it('builds producer-encoded Zarr into v5 and serves its map-data, samples and model-level profiles', async () => {
  const root = await mkdtemp(join(tmpdir(), 'av-wrf-zarr-preview-')), product = WRF_ZARR_FIXTURE;
  try {
    const manifestPath = await buildForecast({ out: root, product, provider: createWrfZarrProvider(product),
      cycle: WRF_ZARR_CYCLE, sourceStore: createWrfFixtureStore(), mask: denseFixtureMask(product, product.grid),
      wholeDomain: await syntheticWholeDomain(root, product), deriveOptions: { daylightOnly: false }, numericWind: true });
    const manifest = manifestV5Schema.parse(JSON.parse(await readFile(manifestPath, 'utf8')));
    expect(manifest.frames).toHaveLength(2);
    expect(manifest.artifacts).toEqual([]);
    expect(manifest.mapData).toBeDefined();
    const persistTo = join(root, 'state');
    await seedLocalBuild({ manifestPath, persistTo, trustedProduct: product });
    const worker = await startFixtureWorker('wrf-zarr-fixture-worker.ts', persistTo);
    try {
      const read = okReader(`http://${worker.address}:${worker.port}`), pinned = `/v1/models/${product.modelId}/runs/${manifest.buildId}`;
      await read(`/v1/models/${product.modelId}/latest?expand=manifest`);
      expect(await (await read('/v1/catalog')).json()).toMatchObject({ models: [expect.objectContaining({ model: product.modelId, available: true })] });
      expect(await (await read(`${pinned}/provenance?frame=f001`)).json()).toMatchObject({ receipt: {
        schemaId: contract.schemaId, schemaVersion: contract.schemaVersion,
        definitions: { capeParcel: contract.capeParcelDefinition, lowCloud: contract.lowCloudDefinition }
      } });
      const point = gridToGeographic(product.grid, 2, 1)!, query = `lat=${point.lat}&lon=${point.lon}&frame=f001`;
      const sample = sampleResponseV5Schema.parse(await (await read(`${pinned}/sample?${query}&layers=precip-rate,sfc-temp-c,usable-lift-agl`)).json());
      expect(sample.frames[0]!.layers).toMatchObject({ 'precip-rate': { value: 1.75, status: 'valid' },
        'sfc-temp-c': { value: expect.closeTo(20.725, 1) }, 'usable-lift-agl': { surfaceId: 'fine' } });
      const profile = profileResponseSchema.parse(await (await read(`${pinned}/profile?${query}`)).json());
      const column = profile.frames[0]!.profile;
      expect(column.modelTerrainM).toBe(107);
      expect(column.levels.map(level => level.pressureHpa)).toEqual([949.9, 899.9, 849.9]);
      expect(column.levels[0]).toMatchObject({ uWindMps: 11.75, vWindMps: -4.12, omegaPaS: -0.3 });
      expect((await fetch(`http://${worker.address}:${worker.port}/tiles/${product.modelId}/${manifest.buildId}/usable-lift-agl/f001/0/0/0.webp`, { signal: AbortSignal.timeout(5000) })).status).toBe(404);
      const mapFrame = await read(`${pinned}/data/f001`);
      expect(await mapFrame.json()).toMatchObject({ version: WIND_FRAME_VERSION });
    } finally { await worker.stop(); }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);
