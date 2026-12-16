import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAYER_IDS, LAYERS, layerSurface, MAX_NATIVE_ZOOM, renderedLayers, manifestV5Schema, sampleResponseV5Schema } from '@av/contracts';
import { REPRESENTATIVE_PRODUCTS } from '../../../tests/model-fixtures';
import { createApp } from '../src/index';
import { fetchApi, rangeCalls, retainBuilds, storeManifest, workerEnv } from './api-env';
import { NOW, commonPoint, createGroupedV5Fixture, createV5Fixture } from './v5-fixture';

const noRanges = (fixture: ReturnType<typeof createV5Fixture>) => expect(rangeCalls(fixture.get).length > 0).toBe(false);
const upgrades = REPRESENTATIVE_PRODUCTS.map(product => ({ product, olderZoom: MAX_NATIVE_ZOOM - 2, zoom: MAX_NATIVE_ZOOM }));

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

describe('retained v5 zoom compatibility', () => {
  it('rejects every sample-only tile and TileJSON layer before coverage or archive reads', async () => {
    const layers = LAYER_IDS.filter(layer => LAYERS[layer].delivery === 'samples-only' && layerSurface(layer) === 'native');
    expect(layers).toHaveLength(27);
    expect(layers).toContain('precip-rate');
    const fixture = createV5Fixture({ nativeLayers: layers });
    const root = `/v1/models/gfs/runs/${fixture.buildId}`;
    for (const layer of layers) for (const path of [`${root}/layers/${layer}/h001/tilejson.json`, `/tiles/gfs/${fixture.buildId}/${layer}/h001/0/0/0.webp`]) {
      const response = await fixture.request(path);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ title: 'unknown-resource' });
    }
    expect(fixture.get.mock.calls.some(([key]) => key.startsWith('coverage/') || key.endsWith('.pmtiles'))).toBe(false);
  });

  it('serves a raster-free build (samples-only lift) with 200 on latest/manifest and 404 on tile routes', async () => {
    const fixture = createV5Fixture({ legacyLiftDelivery: false });
    expect(fixture.manifest.artifacts).toEqual([]);
    const latest = await fixture.request('/v1/models/gfs/latest?expand=manifest');
    expect(latest.status).toBe(200);
    expect((await latest.json() as { templates: Record<string, string> }).templates).toEqual({});
    for (const layer of ['usable-lift-msl', 'usable-lift-agl'] as const) {
      for (const path of [`/v1/models/gfs/runs/${fixture.buildId}/layers/${layer}/h001/tilejson.json`, `/tiles/gfs/${fixture.buildId}/${layer}/h001/0/0/0.webp`]) {
        const response = await fixture.request(path);
        expect(response.status).toBe(404);
        expect(await response.json()).toMatchObject({ title: 'unknown-resource' });
      }
    }
    expect(fixture.get.mock.calls.some(([key]) => key.startsWith('coverage/') || key.endsWith('.pmtiles'))).toBe(false);
  });

  it('rejects a manifest with mixed lift delivery (one samples-only, one legacy) as 503 publication-invalid', async () => {
    const fixture = createV5Fixture({ legacyLiftDelivery: false });
    delete fixture.manifest.descriptors.layers['usable-lift-agl']!.delivery;
    storeManifest(fixture);
    const response = await fixture.request('/v1/models/gfs/latest?expand=manifest');
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ title: 'publication-invalid' });
  });

  it('keeps a missing rendered archive descriptor as a publication failure', async () => {
    const fixture = createV5Fixture();
    fixture.manifest.artifacts = fixture.manifest.artifacts.filter(artifact => artifact.layer !== 'usable-lift-msl' || artifact.frame !== 'h001');
    storeManifest(fixture);
    for (const path of [`/v1/models/gfs/runs/${fixture.buildId}/layers/usable-lift-msl/h001/tilejson.json`, `/tiles/gfs/${fixture.buildId}/usable-lift-msl/h001/0/0/0.webp`]) {
      const response = await fixture.request(path);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ title: 'publication-invalid' });
    }
    expect(fixture.get.mock.calls.some(([key]) => key.endsWith('.pmtiles'))).toBe(false);
  });

  it.each(upgrades)('serves retained and new $product.modelId builds after upgrading z$olderZoom to z$zoom', async ({ product, olderZoom, zoom }) => {
    const previous = createV5Fixture({ product, maxZoom: olderZoom });
    const current = createV5Fixture({ product, maxZoom: zoom, buildId: '20261101T000000Z-00000000-0000-0000-0000-000000000002' });
    const manifests = [previous.manifest, current.manifest];
    retainBuilds(current, [previous]);
    const latest = await current.request(`/v1/models/${product.modelId}/latest?expand=manifest`);
    expect(latest.status).toBe(200);
    expect(await latest.json()).toMatchObject({ manifest: { buildId: current.buildId, surfaces: current.manifest.surfaces.map(surface => ({ coverage: { maxZoom: surface.coverage.maxZoom } })) } });

    for (const manifest of manifests) {
      const root = `/v1/models/${product.modelId}/runs/${manifest.buildId}`;
      const response = await current.request(root);
      expect(response.status).toBe(200);
      const served = manifestV5Schema.parse(await response.json());
      expect(served.surfaces).toEqual(manifest.surfaces);
      const sample = await current.request(`${root}/sample?lat=${commonPoint.lat}&lon=${commonPoint.lon}&frame=all`);
      expect(sample.status).toBe(200);
      const body = sampleResponseV5Schema.parse(await sample.json());
      expect(body.buildId).toBe(manifest.buildId);
      expect(body.frames.map(frame => frame.id)).toEqual(manifest.frames.map(frame => frame.id));
      expect(body.frames[0].layers['usable-lift-msl']).toMatchObject({ value: 310.25, status: 'valid', surfaceId: 'fine' });
      expect(body.frames[0].layers['usable-lift-agl']).toMatchObject({ value: 610.25, status: 'valid', surfaceId: 'fine' });
      if (product.layers.includes('precip-rate')) expect(body.frames[0].layers['precip-rate']).toMatchObject({ value: 7, status: 'valid', surfaceId: 'native' });
      else expect(body.frames[0].layers).not.toHaveProperty('precip-rate');

      for (const surface of manifest.surfaces) for (const layer of renderedLayers(surface.layers)) {
        const frame = manifest.frames[0].id, maxZoom = surface.coverage.maxZoom;
        const tilejson = await current.request(`${root}/layers/${layer}/${frame}/tilejson.json`);
        expect(tilejson.status).toBe(200);
        expect(await tilejson.json()).toMatchObject({ maxzoom: maxZoom });
        const tile = await current.request(`/tiles/${product.modelId}/${manifest.buildId}/${layer}/${frame}/${maxZoom}/0/0.webp`);
        expect(tile.status).toBe(200);
        expect(tile.headers.get('content-type')).toBe('image/webp');
        expect(new TextDecoder().decode(new Uint8Array(await tile.arrayBuffer()).subarray(0, 4))).toBe('RIFF');
        const beyond = await current.request(`/tiles/${product.modelId}/${manifest.buildId}/${layer}/${frame}/${maxZoom + 1}/0/0.webp`);
        expect(beyond.status).toBe(400);
        await beyond.body?.cancel();
      }
    }
  });

  it.each(REPRESENTATIVE_PRODUCTS)('retains cached $modelId builds after decreasing the configured zoom', async product => {
    const fixture = createV5Fixture({ product, maxZoom: MAX_NATIVE_ZOOM });
    const path = `/v1/models/${product.modelId}/latest?expand=manifest`;
    const accepted = await fixture.request(path);
    expect(accepted.status).toBe(200);
    await accepted.body?.cancel();
    const limited = createApp({ products: { [product.modelId]: { ...fixture.product, maxNativeZoom: 0 } } });
    const response = await fetchApi(limited, path, workerEnv(fixture.bucket), { ip: null });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ manifest: { buildId: fixture.buildId } });
    noRanges(fixture);
    const samplePath = `/v1/models/${product.modelId}/runs/${fixture.buildId}/sample?lat=${commonPoint.lat}&lon=${commonPoint.lon}&frame=all`;
    const retainedSample = await fetchApi(limited, samplePath, workerEnv(fixture.bucket));
    expect(retainedSample.status).toBe(200);
    expect(sampleResponseV5Schema.parse(await retainedSample.json()).frames[0].layers['usable-lift-msl'].value).toBe(310.25);
  });

  it.each(REPRESENTATIVE_PRODUCTS)('serves distinct $modelId zooms and sample layouts from one immutable master', async product => {
    const older = createV5Fixture({ product, maxZoom: MAX_NATIVE_ZOOM, renderZoom: 6 });
    const current = createGroupedV5Fixture({ product, maxZoom: MAX_NATIVE_ZOOM, renderZoom: 8, groups: [[1], [2]],
      buildId: '20261101T000000Z-00000000-0000-0000-0000-000000000002' });
    expect(current.manifest.surfaces.map(surface => surface.coverage.hash)).toEqual(older.manifest.surfaces.map(surface => surface.coverage.hash));
    retainBuilds(current, [older]);
    for (const expected of [older.manifest, current.manifest, older.manifest]) {
      const root = `/v1/models/${product.modelId}/runs/${expected.buildId}`;
      const response = await current.request(`${root}/sample?lat=${commonPoint.lat}&lon=${commonPoint.lon}&frame=all`);
      expect(response.status).toBe(200);
      const sample = sampleResponseV5Schema.parse(await response.json());
      expect(sample.buildId).toBe(expected.buildId);
      expect(sample.frames.map(frame => frame.layers['usable-lift-msl'].value)).toEqual([310.25, 320.25]);
      const layer = expected.layers[0], frame = expected.frames[0].id, zoom = expected.surfaces[0].coverage.maxZoom;
      const tilejson = await current.request(`${root}/layers/${layer}/${frame}/tilejson.json`);
      expect(tilejson.status).toBe(200); expect(await tilejson.json()).toMatchObject({ maxzoom: zoom });
      const tile = await current.request(`/tiles/${product.modelId}/${expected.buildId}/${layer}/${frame}/${zoom}/0/0.webp`);
      expect(tile.status).toBe(200); await tile.body?.cancel();
      const beyond = await current.request(`/tiles/${product.modelId}/${expected.buildId}/${layer}/${frame}/${zoom + 1}/0/0.webp`);
      expect(beyond.status).toBe(400); await beyond.body?.cancel();
    }
  });

  it('rejects a manifest above the hard wire zoom limit', async () => {
    const fixture = createV5Fixture({ maxZoom: MAX_NATIVE_ZOOM });
    fixture.manifest.surfaces[0].coverage.maxZoom = MAX_NATIVE_ZOOM + 1;
    storeManifest(fixture);
    const response = await fixture.request(`/v1/models/${fixture.product.modelId}/latest?expand=manifest`);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ title: 'publication-invalid' });
    noRanges(fixture);
  });

  it.each(upgrades)('rejects a $product.modelId descriptor below its rendered zoom', async ({ product, olderZoom }) => {
    const fixture = createV5Fixture({ product, maxZoom: olderZoom });
    fixture.manifest.surfaces[0].coverage.maxZoom++;
    storeManifest(fixture);
    const latest = await fixture.request(`/v1/models/${product.modelId}/latest?expand=manifest`);
    expect(latest.status).toBe(200);
    await latest.body?.cancel();
    for (const path of [
      `/tiles/${product.modelId}/${fixture.buildId}/usable-lift-msl/h001/0/0/0.webp`,
      `/v1/models/${product.modelId}/runs/${fixture.buildId}/sample?lat=${commonPoint.lat}&lon=${commonPoint.lon}&layers=usable-lift-msl`
    ]) {
      const response = await fixture.request(path);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ title: 'coverage-unavailable' });
    }
    noRanges(fixture);
  });
});
