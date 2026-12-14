import { describe, expect, it, vi } from 'vitest';
import configuration from '../config/models.json' with { type: 'json' };
import { geographicToGrid, gridToGeographic } from './geometry.js';
import { isStarRatingLayer } from './layers.js';
import { DEFAULT_MODEL, DEFAULT_PRODUCT, MAX_MODEL_WORKERS, PRODUCTS, assertCheckModels, defineProduct, getProduct, mapFrameCount, sourceIntervalHours } from './products.js';

// It keeps the configured type: spreading the union of every model literal into a new object
// type exhausts tsc's inference cache once the list reaches eight models.
const configured = structuredClone(configuration.models[0]);
const base = getProduct(configured.modelId)!;
const raw = { ...configured, forecast: { ...base.forecast, expectedRunsPerDay: base.expectedRunsPerDay }, freshness: base.freshness,
  execution: { ...configured.execution, shards: base.execution.shards } };

function withWindow(window: unknown) {
  return defineProduct({ ...configured, forecast: { ...configured.forecast, window } });
}

describe('model configuration', () => {
  it('resolves each model window once for consumers and source adapters', () => {
    for (const settings of configuration.models) {
      const product = getProduct(settings.modelId)!;
      const window: { endHour: number; tailStepHours: number; minHorizonHours: number; framesPerShard: number; mapEndHour?: number; tailFramesPerShard?: number } = settings.forecast.window;
      expect(product.expectedRunsPerDay).toBe(settings.forecast.expectedRunsPerDay);
      expect(product.source).toEqual(settings.source);
      expect(product.frameHours).toBe(product.forecast.hours);
      expect(product.frameHours.every((hour, index, hours) => Number.isSafeInteger(hour) && hour > 0 && (!index || hour > hours[index - 1]))).toBe(true);
      // A model may end its maps before its frames; the tail then shards by its own size.
      expect(product.mapEndHour).toBe(window.mapEndHour ?? product.frameHours.at(-1));
      expect(product.forecast.mapEndHour).toBe(product.mapEndHour);
      expect(product.tailFramesPerShard).toBe(window.tailFramesPerShard);
      const map = product.frameHours.filter(hour => hour <= product.mapEndHour!).length, tail = product.frameHours.length - map;
      expect(mapFrameCount(product)).toBe(map);
      expect(product.execution.shards).toBe(window.tailFramesPerShard === undefined ? Math.ceil(product.frameHours.length / window.framesPerShard)
        : Math.ceil(map / window.framesPerShard) + Math.ceil(tail / window.tailFramesPerShard));
      expect(product.freshness.minHorizonHours).toBe(window.minHorizonHours);
      expect(product.frameHours.at(-1)).toBeLessThanOrEqual(window.endHour);
      expect(product.frameHours.at(-1)! + window.tailStepHours).toBeGreaterThan(window.endHour);
    }
  });

  it.each([
    { window: { hourlyThrough: 2, endHour: 11, tailStepHours: 3, minHorizonHours: 7, framesPerShard: 2 }, hours: [1, 2, 5, 8, 11], shards: 3 },
    { window: { hourlyThrough: 4, endHour: 14, tailStepHours: 4, minHorizonHours: 6, framesPerShard: 1 }, hours: [1, 2, 3, 4, 8, 12], shards: 6 },
    { window: { hourlyThrough: 6, endHour: 6, tailStepHours: 3, minHorizonHours: 0, framesPerShard: 3 }, hours: [1, 2, 3, 4, 5, 6], shards: 2 }
  ])('propagates one tuned window through hours, maps, freshness and compute groups: $window', ({ window, hours, shards }) => {
    const product = withWindow(window);
    expect(product.frameHours).toEqual(hours);
    expect(product.forecast.hours).toBe(product.frameHours);
    expect(product.mapEndHour).toBe(hours.at(-1));
    expect(product.forecast.mapEndHour).toBe(product.mapEndHour);
    expect(mapFrameCount(product)).toBe(hours.length);
    expect(product.execution.shards).toBe(shards);
    expect(product.freshness.minHorizonHours).toBe(window.minHorizonHours);
    expect(product.execution.parallelism).toBe(base.execution.parallelism);
    expect([27, 123].map(hour => sourceIntervalHours(product, hour))).toEqual([1, 3]);
  });

  it('ends maps before frames and shards the tail by its own size', () => {
    const window = { hourlyThrough: 24, endHour: 168, tailStepHours: 3, mapEndHour: 72, minHorizonHours: 48, framesPerShard: 1, tailFramesPerShard: 4 };
    const product = withWindow(window);
    expect(product.frameHours).toHaveLength(72);
    expect(product.frameHours.at(-1)).toBe(168);
    expect([product.mapEndHour, product.forecast.mapEndHour, mapFrameCount(product)]).toEqual([72, 72, 40]);
    expect([product.tailFramesPerShard, product.forecast.tailFramesPerShard]).toEqual([4, 4]);
    expect(product.execution.shards).toBe(48);
    expect(product.freshness.minHorizonHours).toBe(48);
    const { tailFramesPerShard: _tail, ...mapOnly } = window;
    expect(withWindow(mapOnly)).toMatchObject({ mapEndHour: 72, execution: { shards: 72 } });
    expect(withWindow(mapOnly)).not.toHaveProperty('tailFramesPerShard');
    // The default equals the derived end, so spelling it out changes nothing.
    const { mapEndHour: _map, tailFramesPerShard: _t, ...derived } = window;
    expect(withWindow({ ...derived, mapEndHour: 168 })).toEqual(withWindow(derived));
    // Without tail shards the count stays one even split of every frame, as forecastShardGroups partitions it.
    expect(withWindow({ ...mapOnly, framesPerShard: 3 }).execution.shards).toBe(24);
  });

  const axis = 'map end must be a frame hour at or after the hourly prefix', horizon = 'lacks its useful horizon';
  it.each([
    [{ mapEndHour: 70 }, axis], [{ mapEndHour: 171 }, axis], [{ mapEndHour: 12, minHorizonHours: 6 }, axis], [{ mapEndHour: 12 }, horizon],
    [{ mapEndHour: 0 }, 'Too small'], [{ mapEndHour: 72.5 }, 'expected int'],
    [{ mapEndHour: 48, minHorizonHours: 48 }, horizon], [{ mapEndHour: 72, minHorizonHours: 72 }, horizon],
    [{ tailFramesPerShard: 4 }, 'tail shards require mapEndHour'], [{ mapEndHour: 168, tailFramesPerShard: 4 }, 'Tail shards require a frame after mapEndHour'],
    [{ mapEndHour: 72, tailFramesPerShard: 0 }, 'Too small'], [{ mapEndHour: 72, tailFramesPerShard: 257 }, 'Too big']
  ])('rejects a map end off the hour axis, before the hourly prefix, past the frames or inside the useful horizon: %j', (invalid, message) => {
    expect(() => withWindow({ hourlyThrough: 24, endHour: 168, tailStepHours: 3, minHorizonHours: 48, framesPerShard: 1, ...invalid })).toThrow(message);
  });

  it('requires mapEndHour for tail shards on a product without a window', () => {
    const { window: _window, ...forecast } = configured.forecast;
    const explicit = { ...configured, forecast: { ...forecast, hours: [1, 2, 3], intervalHours: 1 }, execution: { ...configured.execution, shards: 2 },
      freshness: { ...configured.freshness, minHorizonHours: 1 } };
    expect(defineProduct({ ...explicit, forecast: { ...explicit.forecast, mapEndHour: 2, tailFramesPerShard: 1 } })).toMatchObject({ mapEndHour: 2, tailFramesPerShard: 1 });
    expect(() => defineProduct({ ...explicit, forecast: { ...explicit.forecast, tailFramesPerShard: 1 } })).toThrow('Tail shards require mapEndHour');
    expect(() => defineProduct({ ...explicit, forecast: { ...explicit.forecast, mapEndHour: 3, tailFramesPerShard: 1 } })).toThrow('Tail shards require a frame after mapEndHour');
    // Two tail shards for hours 4..6 and at least one for the map prefix.
    const sixHours = { ...explicit, forecast: { ...explicit.forecast, hours: [1, 2, 3, 4, 5, 6], mapEndHour: 3, tailFramesPerShard: 2 } };
    for (const shards of [1, 2]) expect(() => defineProduct({ ...sixHours, execution: { ...explicit.execution, shards } })).toThrow('Execution shards cannot hold the map prefix and tail shards');
    expect(defineProduct({ ...sixHours, execution: { ...explicit.execution, shards: 3 } }).execution.shards).toBe(3);
  });

  it.each([
    { hourlyThrough: 0 }, { hourlyThrough: 257 }, { hourlyThrough: 2.5 },
    { endHour: configured.forecast.window.hourlyThrough - 1 }, { endHour: Infinity }, { endHour: Number.MAX_SAFE_INTEGER + 1 },
    { endHour: 1_000, tailStepHours: 1 }, { tailStepHours: 0 }, { tailStepHours: NaN },
    { minHorizonHours: -1 }, { minHorizonHours: Number.MAX_SAFE_INTEGER }, { minHorizonHours: configured.forecast.window.endHour },
    { hourlyThrough: 4, endHour: 14, tailStepHours: 4, minHorizonHours: 12 },
    { framesPerShard: 0 }, { framesPerShard: 257 }, { typo: 1 }
  ])('rejects an invalid or unbounded window before generating hours: %j', invalid => {
    expect(() => withWindow({ ...configured.forecast.window, ...invalid })).toThrow();
  });

  it.each([
    { forecast: { ...configured.forecast, hours: [1] } },
    { forecast: { ...configured.forecast, mapEndHour: 1 } },
    { forecast: { ...configured.forecast, tailFramesPerShard: 1 } },
    { execution: { ...configured.execution, shards: 1 } },
    { freshness: { ...configured.freshness, minHorizonHours: 0 } }
  ])('rejects a second configured owner for a derived window field: %j', duplicate => {
    expect(() => defineProduct({ ...configured, ...duplicate })).toThrow('Forecast window owns');
  });

  it('requires rain for the layers that read it', () => {
    expect(configured.layers).toContain('star-rating');
    expect(() => defineProduct({ ...configured, layers: configured.layers.filter(layer => layer !== 'precip-rate') })).toThrow('requires precip-rate');
  });

  it('gives every product the stars and CAPE that storm bolts and the CAPE field read', () => {
    for (const product of PRODUCTS) expect(product.layers).toEqual(expect.arrayContaining(['star-rating', 'precip-rate', 'cape-jkg']));
  });

  it('requires star rating beside the surface LCL, whose Cloud base hilltop bit reads the star ridge', () => {
    expect(() => defineProduct({ ...configured, layers: configured.layers.filter(layer => !isStarRatingLayer(layer)) })).toThrow('surface-lcl-msl requires star rating');
  });

  it('requires a positive expected run count', () => {
    const { expectedRunsPerDay: _runs, ...forecast } = configured.forecast;
    expect(() => defineProduct({ ...configured, forecast })).toThrow();
    for (const expectedRunsPerDay of [0, -1, 1.5, 25]) {
      expect(() => defineProduct({ ...configured, forecast: { ...forecast, expectedRunsPerDay } })).toThrow();
    }
  });

  it('names each WRF nest\'s forcing model as its check model', () => {
    // av-wrf config/products: wrf-armenia-3km is driven by ICON-EU, wrf-va-1km by RRFS, wrf-nz-alps-1p5km by ICON global.
    expect(Object.fromEntries(PRODUCTS.filter(product => product.checkModel).map(product => [product.modelId, product.checkModel])))
      .toEqual({ 'av-wrf': 'icon-eu', 'wrf-va-1km': 'rrfs', 'wrf-nz-alps-1p5km': 'icon' });
    expect(PRODUCTS.filter(product => product.source.modelFamily === 'wrf').every(product => product.checkModel)).toBe(true);
  });

  it('requires a check model to be another configured model outside the WRF family', () => {
    expect(() => defineProduct({ ...configured, checkModel: configured.modelId })).toThrow('its own check model');
    expect(() => defineProduct({ ...configured, checkModel: 'Not An Id' })).toThrow();
    expect(defineProduct({ ...configured, checkModel: 'icon-eu' }).checkModel).toBe('icon-eu');
    expect(defineProduct(configured)).not.toHaveProperty('checkModel');
    const nest = getProduct('av-wrf')!;
    expect(() => assertCheckModels(PRODUCTS)).not.toThrow();
    expect(() => assertCheckModels([...PRODUCTS.filter(product => product !== nest), { ...nest, checkModel: 'ecmwf' }])).toThrow('configured non-WRF model');
    expect(() => assertCheckModels([...PRODUCTS.filter(product => product !== nest), { ...nest, checkModel: 'wrf-va-1km' }])).toThrow('configured non-WRF model');
  });

  it('lets every av-wrf product publish up to 3 hours before its cycle origin', () => {
    // av-wrf starts each run from an earlier boundary cycle, so a run can finish before the origin it is labelled with.
    const wrf = PRODUCTS.filter(product => product.upstream.provider === 'av-wrf');
    expect(wrf.map(product => [product.modelId, product.freshness.maxEarlyHours])).toEqual(wrf.map(product => [product.modelId, 3]));
  });

  it('publishes the Virginia 1 km WRF product on its 12Z cycle for leads 1 through 24', () => {
    const product = getProduct('wrf-va-1km')!;
    expect([product.id, product.forecast.cycleHoursUtc, product.frameHours, product.execution.shards, product.expectedRunsPerDay])
      .toEqual(['wrf-va-1km-soaring', [12], Array.from({ length: 24 }, (_, hour) => hour + 1), 12, 1]);
    expect(product.freshness).toEqual({ maxCycleAgeHours: 6, minHorizonHours: 18, maxEarlyHours: 3 });
    expect(product.monitoring).toEqual({ environments: ['staging', 'production'], maxCycleAgeHours: 30, minHorizonHours: 0 });
    for (const [modelId, monitoring] of [
      ['gfs', { environments: ['staging', 'production'], maxCycleAgeHours: 18, minHorizonHours: 48 }],
      ['icon-eu', { environments: ['staging', 'production'], maxCycleAgeHours: 18, minHorizonHours: 48 }],
      ['rrfs', { environments: ['staging', 'production'], maxCycleAgeHours: 12, minHorizonHours: 48 }],
      ['av-wrf', { environments: ['staging', 'production'], maxCycleAgeHours: 36, minHorizonHours: 36 }],
      ['hrdps', { environments: ['staging', 'production'], maxCycleAgeHours: 12, minHorizonHours: 36 }]
    ] as const) {
      const existing = getProduct(modelId)!;
      expect(existing.monitoring).toEqual(monitoring);
      expect([existing.freshness.maxCycleAgeHours, existing.freshness.minHorizonHours]).toEqual([monitoring.maxCycleAgeHours, monitoring.minHorizonHours]);
    }
    // WRF producers write every hourly lead; a 3 h window lags thermal onset and decay by 1.5 h and dilutes showers.
    for (const wrf of PRODUCTS.filter(item => item.upstream.provider === 'av-wrf')) {
      expect(wrf.frameHours.every(hour => sourceIntervalHours(wrf, hour) === 1)).toBe(true);
    }
    expect(getProduct('av-wrf')!.frameHours).toEqual(Array.from({ length: 72 }, (_, i) => i + 1));
    expect(product.grid).toMatchObject({
      width: 156, height: 114, dxM: 1000, dyM: 1000, x0M: -77500, y0M: -56500,
      centralMeridianDeg: -78.5, latitudeOfOriginDeg: 38.7, standardParallel1Deg: 37.5, standardParallel2Deg: 39.5
    });
    expect(product.upstream).toEqual({ protocol: 'wrf-zarr-v3', provider: 'av-wrf', modelId: 'wrf-va-1km' });
  });

  it('publishes the Southern Alps 1.5 km WRF product on its 12Z cycle for leads 1 through 48', () => {
    const product = getProduct('wrf-nz-alps-1p5km')!;
    expect([product.forecast.cycleHoursUtc, product.frameHours, product.execution.shards])
      .toEqual([[12], Array.from({ length: 48 }, (_, hour) => hour + 1), 24]);
    expect(product.freshness).toEqual({ maxCycleAgeHours: 18, minHorizonHours: 30, maxEarlyHours: 3 });
    expect(product.upstream).toEqual({ protocol: 'wrf-zarr-v3', provider: 'av-wrf', modelId: 'wrf-nz-alps-1p5km' });
    // PROJ 9.5.1 +proj=lcc +R=6370000 +lon_0=169.18 +lat_0=-44.35 +lat_1=-46 +lat_2=-42.5.
    expect(geographicToGrid(product.grid, -44.488, 169.968)).toEqual({ x: expect.closeTo(174.6463904402, 6), y: expect.closeTo(91.0765313105, 6) });
    expect(gridToGeographic(product.grid, 266, 203)).toEqual({ lat: expect.closeTo(-42.9532233295, 8), lon: expect.closeTo(171.6325822525, 8) });
  });

  it('expects one run per configured cycle', () => {
    for (const settings of configuration.models) expect(getProduct(settings.modelId)!.expectedRunsPerDay).toBe(settings.forecast.cycleHoursUtc.length);
  });

  it('keeps the map prefix and source intervals independent of sparse output hours', () => {
    const hours = [...Array.from({ length: 24 }, (_, i) => i + 1), ...Array.from({ length: 120 }, (_, i) => 27 + i * 3)];
    const product = defineProduct({ ...raw, forecast: { ...raw.forecast, hours, mapEndHour: 24, intervalHours: 1, intervalChange: { fromHour: 123, hours: 3 } } });
    expect([product.frameHours.length, product.frameHours.at(-1), mapFrameCount(product)]).toEqual([144, 384, 24]);
    expect([24, 27, 120, 123, 384].map(hour => sourceIntervalHours(product, hour))).toEqual([1, 1, 1, 3, 3]);
    expect(sourceIntervalHours(product.forecast, 27)).toBe(1);
    expect([mapFrameCount({ frameHours: [3, 6, 9], mapEndHour: 6 }), mapFrameCount({ frameHours: [3, 6, 9] })]).toEqual([2, 3]);
    expect(() => defineProduct({ ...raw, forecast: { ...raw.forecast, hours: [24, 27], mapEndHour: 23 } })).toThrow('Map window');
    expect(() => defineProduct({ ...raw, forecast: { ...raw.forecast, intervalChange: { fromHour: 3, hours: 4 } } })).toThrow('Source interval');
  });
  it('resolves the configured default and rejects prototype names', () => {
    expect(DEFAULT_MODEL).toBe(configuration.defaultModel);
    expect(getProduct(DEFAULT_MODEL)).toBe(DEFAULT_PRODUCT);
    for (const id of ['constructor', '__proto__', 'unknown']) expect(getProduct(id)).toBeUndefined();
  });

  it('bounds each model by the job budget', async () => {
    const first = { ...raw, modelId: 'first', id: 'first-product', execution: { ...raw.execution, parallelism: 2 } };
    const second = { ...first, modelId: 'second', id: 'second-product' };
    try {
      for (const [models, admitted] of [
        [[first, second], true],
        [[{ ...first, execution: { ...first.execution, parallelism: 3 } }], false]
      ] as const) {
        vi.resetModules();
        vi.doMock('../config/models.json', () => ({ default: { defaultModel: first.modelId, parallelism: { jobs: 2, workers: 1 }, models } }));
        const loaded = import('./products.js');
        if (admitted) expect((await loaded).MODEL_IDS).toEqual(models.map(model => model.modelId));
        else await expect(loaded).rejects.toThrow('Forecast trigger parallelism exceeds the job budget');
      }
    } finally { vi.doUnmock('../config/models.json'); vi.resetModules(); }
  });

  it('admits a regional source with independent timing, shards, zoom and worker defaults', () => {
    // Its own hours, so the resolved default model's map end and tail shards do not apply.
    const { mapEndHour: _map, tailFramesPerShard: _tail, ...forecast } = raw.forecast;
    const settings = { ...raw, modelId: 'regional-test', id: 'regional-test-lift',
      coverageDir: 'coverage/regional-test',
      source: { modelFamily: 'regional-test', configurationId: 'regional-source', domainId: 'regional-area' },
      layers: ['usable-lift-agl'],
      forecast: { ...forecast, hours: [3, 6], intervalHours: 3, cycleHoursUtc: [1, 8, 19] },
      execution: { zoom: 2, shards: 24, parallelism: 2 },
      upstream: { protocol: 'regional-source' }
    };
    const product = defineProduct(settings, 1);
    expect([product.layers, product.frameHours, product.forecast.cycleHoursUtc, product.maxNativeZoom]).toEqual([['usable-lift-agl'], [3, 6], [1, 8, 19], 2]);
    expect(product.execution).toEqual({ shards: 24, parallelism: 2, workers: 1 });
    expect(defineProduct({ ...settings, execution: { ...settings.execution, workers: 0 } }, 1).execution.workers).toBe(0);
  });

  it('requires an explicit monitoring enrollment', () => {
    const { monitoring: _monitoring, ...without } = raw;
    expect(() => defineProduct(without)).toThrow();
    expect(defineProduct({ ...raw, monitoring: { environments: ['staging', 'production'], maxCycleAgeHours: 30, minHorizonHours: 0 } }).monitoring).toEqual({ environments: ['staging', 'production'], maxCycleAgeHours: 30, minHorizonHours: 0 });
  });

  it.each([
    { modelId: 'all' },
    { layers: ['invented-layer'] }, { layers: ['usable-lift-agl', 'usable-lift-agl'] },
    { capabilities: { ...raw.capabilities, verticalCoordinate: 'hybrid-guess' } },
    { forecast: { ...raw.forecast, hours: [3, 1] } },
    { forecast: { ...raw.forecast, hours: [1, 3], intervalHours: 2 } },
    { forecast: { ...raw.forecast, cycleHoursUtc: [0, 24] } },
    { coverageDir: '../../outside' },
    { monitoring: { environments: ['production', 'production'], maxCycleAgeHours: 18, minHorizonHours: 48 } },
    { monitoring: { environments: ['preview'], maxCycleAgeHours: 18, minHorizonHours: 48 } },
    { monitoring: { environments: ['production'], maxCycleAgeHours: 0, minHorizonHours: 48 } },
    { monitoring: { environments: ['production'], maxCycleAgeHours: Number.POSITIVE_INFINITY, minHorizonHours: 48 } },
    { monitoring: { environments: ['production'], maxCycleAgeHours: 18, minHorizonHours: -1 } },
    { terrainSubdivisonFactor: 4 }, { source: { ...raw.source, typo: 1 } }, { freshness: { ...raw.freshness, maxEarlyHour: 2 } },
    { forecast: { ...raw.forecast, typo: 1 } }, { coverage: { ...raw.coverage, probes: [['x', 1, 2]] } },
    { coverage: { ...raw.coverage, includedA3: ['ZAF', 'ZAF'] } }, { coverage: { ...raw.coverage, includedA3: ['RUS'] } },
    { coverage: { ...raw.coverage, includedA3: ['zaf'] } }, { coverage: { ...raw.coverage, excludedContinents: undefined } }
  ])('rejects unsupported or ambiguous configuration %j', invalid => {
    expect(() => defineProduct({ ...raw, ...invalid })).toThrow();
  });

  it.each([
    { zoom: -1 }, { zoom: 11 }, { shards: 0 }, { shards: 257 }, { parallelism: 0 },
    { workers: -1 }, { workers: MAX_MODEL_WORKERS + 1 }, { schedule: [] }, { typo: 1 }
  ])('rejects invalid execution settings %j', invalid => {
    expect(() => defineProduct({ ...raw, execution: { ...raw.execution, ...invalid } })).toThrow();
  });
});
