import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { gridToGeographic, manifestV5Schema } from '@av/contracts';
import { validateNormalizedFrame } from '@av/forecast/inputs';
import { WRF_ZARR_FIXTURE } from '../../../../scripts/fixtures/wrf-zarr-product.js';
import { createWrfFixtureStore } from '../../../../scripts/fixtures/wrf-zarr-store.js';
import { denseFixtureMask, syntheticWholeDomain } from '../../../../scripts/fixtures/whole-domain.js';
import ready from '../../../../scripts/fixtures/wrf-zarr/_ready.json' with { type: 'json' };
import oracle from '../../../../scripts/fixtures/wrf-zarr/oracle.json' with { type: 'json' };
import { buildForecast } from '../build.js';
import { buildShard, createBuildPlan, finalizeBuild, verifyBuildReceipts } from '../parallel.js';
import type { ForecastSourceStore } from '../provider.js';
import { createWrfZarrProvider } from './provider.js';
import { readRun } from './ready.js';
import { useTempDirs } from '~tests/temp-dirs.js';
import { MemoryStorage } from '~tests/memory-storage.js';

const temp = useTempDirs();

it('discovers the configured producer model independently of its public catalog identity', async () => {
  const model = { ...WRF_ZARR_FIXTURE, modelId: 'public-forecast',
    upstream: { ...WRF_ZARR_FIXTURE.upstream, modelId: WRF_ZARR_FIXTURE.modelId } };
  const store = createWrfFixtureStore(), get = store.get, keys: string[] = [];
  store.get = async (key, ...args) => { keys.push(key); return get(key, ...args); };
  const run = await readRun(model, { store });
  expect(keys[0]).toBe(`upstream/${WRF_ZARR_FIXTURE.modelId}/latest.json`);
  expect(run.receipt.model_id).toBe(WRF_ZARR_FIXTURE.modelId);
  expect(run.pin.key).toBe(keys[1]);
  await expect(readRun(model, { store, cycle: run.cycle, sourcePin: {
    ...run.pin, key: run.pin.key.replace(WRF_ZARR_FIXTURE.modelId, model.modelId)
  } })).rejects.toThrow('receipt key');
});

it('serves independently pinned northern and southern domains through the same provider', async () => {
  const base = WRF_ZARR_FIXTURE.grid, pins = new Set<string>(), values = oracle.samples[0]!.fields;
  if (base.kind !== 'lambert-conformal') throw new Error('Expected Lambert fixture');
  const original = createWrfFixtureStore(), originalPrefix = `upstream/${ready.model_id}/${ready.cycle_partition}/`;
  const originalGroup = (await original.get(`${originalPrefix}forecast.zarr/zarr.json`, undefined, 16 * 1024))!;
  const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  for (const [domain, sign, meridian, x0, y0] of [['north', 1, 44.5, -6000, -3000], ['south', -1, 173, 100000, 200000]] as const) {
    const sourceModel = `source-${domain}`, prefix = `upstream/${sourceModel}/${ready.cycle_partition}/`;
    const grid = { ...base, centralMeridianDeg: meridian, latitudeOfOriginDeg: sign * 40.2,
      standardParallel1Deg: sign * 38.5, standardParallel2Deg: sign * 41.8, x0M: x0, y0M: y0 };
    const corners = [[0, 0], [0, grid.height - 1], [grid.width - 1, 0], [grid.width - 1, grid.height - 1]]
      .map(([x, y]) => gridToGeographic(grid, x!, y!)!);
    const bounds = [Math.min(...corners.map(point => point.lon)), Math.min(...corners.map(point => point.lat)),
      Math.max(...corners.map(point => point.lon)), Math.max(...corners.map(point => point.lat))] as const;
    const model = { ...WRF_ZARR_FIXTURE, modelId: `public-${domain}`, grid, bounds,
      source: { modelFamily: 'wrf', configurationId: `configured-${domain}`, domainId: domain },
      upstream: { ...WRF_ZARR_FIXTURE.upstream, modelId: sourceModel } };
    const receipt = structuredClone(ready), group = JSON.parse(Buffer.from(originalGroup.bytes).toString());
    receipt.model_id = sourceModel; receipt.grid = { ...receipt.grid, ...grid }; group.attributes.grid = grid;
    for (const [name, value] of [['Central_Meridian', meridian], ['Latitude_Of_Origin', grid.latitudeOfOriginDeg],
      ['Standard_Parallel_1', grid.standardParallel1Deg], ['Standard_Parallel_2', grid.standardParallel2Deg]]) {
      group.attributes.crs_wkt = group.attributes.crs_wkt.replace(new RegExp(`PARAMETER\\["${name}",[^\\]]+\\]`), `PARAMETER["${name}",${value}]`);
    }
    const changed = new Map<string, Uint8Array>([['zarr.json', Buffer.from(JSON.stringify(group))]]);
    for (const [name, count, origin, step] of [['x', grid.width, x0, grid.dxM], ['y', grid.height, y0, grid.dyM]] as const) {
      const bytes = Buffer.alloc(count * 8);
      for (let i = 0; i < count; i++) bytes.writeDoubleLE(origin + i * step, i * 8);
      changed.set(`${name}/c/0`, bytes);
    }
    for (const [name, bytes] of changed) receipt.shard_sha256s.find(entry => entry[0] === name)![1] = digest(bytes);
    const store: ForecastSourceStore = {
      async head() { throw new Error('Provider must use authenticated reads'); },
      async get(key, range, maximum, signal) {
        signal?.throwIfAborted();
        if (key === `upstream/${sourceModel}/latest.json`) return { bytes: Buffer.from(JSON.stringify({ model_id: sourceModel,
          cycle_partition: receipt.cycle_partition, publish_origin_utc: receipt.publish_origin_utc, ready_key: `${prefix}_ready.json` })), etag: '' };
        if (!key.startsWith(prefix)) throw new Error('Cross-domain source read');
        if (key === `${prefix}_ready.json`) return { bytes: Buffer.from(JSON.stringify(receipt)), etag: '' };
        const name = key.slice(`${prefix}forecast.zarr/`.length), bytes = changed.get(name);
        return bytes ? { bytes, etag: digest(bytes) } : original.get(key.replace(prefix, originalPrefix), range, maximum, signal);
      }
    };
    const provider = createWrfZarrProvider(model), resolved = await provider.resolveRun!({ store, cacheDir: 'unused' });
    pins.add(resolved.sourcePin.key);
    const sample = oracle.samples[0]!, activeIndices = Uint32Array.of(sample.y * grid.width + sample.x);
    const session = temp.closeLater(await provider.open({ ...resolved, store, cacheDir: 'unused', activeIndices }));
    const frame = await session.acquire(1);
    validateNormalizedFrame(frame, activeIndices, grid, 3, model.layers, 'model-levels');
    expect(frame.grid).toEqual(grid);
    expect(Math.sign(gridToGeographic(frame.grid, sample.x, sample.y)!.lat)).toBe(sign);
    expect(frame.receipt.sourcePin).toEqual(resolved.sourcePin);
    expect(provider.id).toBe(`configured-${domain}`);
    expect(frame.temp2mK[0]).toBe(values.temp_2m_k);
    expect(frame.pressurePa!.map(level => level[0])).toEqual(values.pressure_pa);
    expect(frame.auxLevels!.uWindMps!.map(level => level!.values[0])).toEqual(values.u_earth_mps);
    expect(frame.auxLevels!.omegaPaS!.map(level => level!.values[0])).toEqual(values.omega_pas);
  }
  expect(pins.size).toBe(2);
});

it('carries the forcing cycle a producer records and rejects one outside the origin day', async () => {
  const prefix = `upstream/${ready.model_id}/${ready.cycle_partition}/`, original = createWrfFixtureStore();
  const withForcing = (forcing: string): ForecastSourceStore => ({ ...original,
    async get(key, ...args) {
      return key === `${prefix}_ready.json` ? { bytes: Buffer.from(JSON.stringify({ ...ready, forcing_cycle_utc: forcing })), etag: '' } : original.get(key, ...args);
    } });
  expect((await readRun(WRF_ZARR_FIXTURE, { store: original })).forcingCycle).toBeUndefined();
  // Midnight rollover: an 18Z parent run forces the next day's 00Z origin; a 3 h spin-up forces from 21Z.
  for (const forcing of ['2026-11-12T18:00:00Z', '2026-11-12T21:00:00Z', '2026-11-13T00:00:00Z']) {
    const run = await readRun(WRF_ZARR_FIXTURE, { store: withForcing(forcing) });
    expect(run.forcingCycle).toBe(new Date(forcing).toISOString());
    expect(run.cycle).toBe('2026-11-13T00:00:00.000Z');
    expect((await createWrfZarrProvider(WRF_ZARR_FIXTURE).resolveRun!({ store: withForcing(forcing), cacheDir: 'unused' })).forcingCycle).toBe(run.forcingCycle);
  }
  for (const forcing of ['2026-11-13T01:00:00Z', '2026-11-12T00:00:00Z', '2026-11-12T18:30:00Z']) {
    await expect(readRun(WRF_ZARR_FIXTURE, { store: withForcing(forcing) })).rejects.toThrow('forcing cycle');
  }
  await expect(readRun(WRF_ZARR_FIXTURE, { store: withForcing('yesterday') })).rejects.toThrow();
});

it('validates forcing_profile_id against configured forcingModel while remaining compatible with fixture receipts', async () => {
  const prefix = `upstream/${ready.model_id}/${ready.cycle_partition}/`, original = createWrfFixtureStore();
  const withReceipt = (patch: Record<string, unknown>): ForecastSourceStore => ({ ...original,
    async get(key, ...args) {
      return key === `${prefix}_ready.json` ? { bytes: Buffer.from(JSON.stringify({ ...ready, ...patch })), etag: '' } : original.get(key, ...args);
    } });

  // Fixture profiles stay backward-compatible and omit manifest forcingModel.
  for (const profile of ['fixture', 'synthetic-fixture', '_fixture', 'custom_fixture']) {
    const run = await readRun(WRF_ZARR_FIXTURE, { store: withReceipt({ forcing_profile_id: profile }) });
    expect(run.forcingModel).toBeUndefined();
  }

  // Known versioned profiles resolve to their explicit parent ModelId and match forcingModel.
  for (const [profile, parent] of [
    ['dwd-icon-eu-v1', 'icon-eu'],
    ['dwd-icon-global-v1', 'icon'],
    ['noaa-gfs-0p25-v1', 'gfs'],
    ['noaa-rrfs-conus-3km-v1', 'rrfs']
  ] as const) {
    const model = { ...WRF_ZARR_FIXTURE, forcingModel: parent };
    const run = await readRun(model, { store: withReceipt({ forcing_profile_id: profile }) });
    expect(run.forcingModel).toBe(parent);
    const resolved = await createWrfZarrProvider(model).resolveRun!({ store: withReceipt({ forcing_profile_id: profile }), cacheDir: 'unused' });
    expect(resolved.forcingModel).toBe(parent);
  }

  // Mismatched profile (e.g. GFS profile on ICON-EU WRF product) is rejected.
  await expect(readRun(WRF_ZARR_FIXTURE, { store: withReceipt({ forcing_profile_id: 'noaa-gfs-0p25-v1' }) }))
    .rejects.toThrow('forcing_profile_id noaa-gfs-0p25-v1 (gfs) differs from configured forcingModel icon-eu');
  await expect(readRun({ ...WRF_ZARR_FIXTURE, forcingModel: 'rrfs' }, { store: withReceipt({ forcing_profile_id: 'dwd-icon-eu-v1' }) }))
    .rejects.toThrow('differs from configured forcingModel rrfs');

  // Unknown non-fixture profiles and Object.prototype keys are rejected; strict receiptSchema still rejects empty or extra keys.
  for (const profile of ['ecmwf-ifs-0p1-v1', 'constructor', 'toString', 'valueOf', '__proto__']) {
    await expect(readRun(WRF_ZARR_FIXTURE, { store: withReceipt({ forcing_profile_id: profile }) }))
      .rejects.toThrow(`forcing_profile_id is unknown: ${profile}`);
    await expect(readRun({ ...WRF_ZARR_FIXTURE, forcingModel: undefined }, { store: withReceipt({ forcing_profile_id: profile }) }))
      .rejects.toThrow(`forcing_profile_id is unknown: ${profile}`);
  }
  await expect(readRun({ ...WRF_ZARR_FIXTURE, forcingModel: undefined }, { store: withReceipt({ forcing_profile_id: 'dwd-icon-eu-v1' }) }))
    .rejects.toThrow('differs from configured forcingModel none');
  await expect(readRun(WRF_ZARR_FIXTURE, { store: withReceipt({ forcing_profile_id: '' }) })).rejects.toThrow();
  await expect(readRun(WRF_ZARR_FIXTURE, { store: withReceipt({ unexpected_field: true }) })).rejects.toThrow();
});

it('keeps the admitted WRF parent in the build plan and both serial and parallel manifests', async () => {
  const root = await temp.dir('av-wrf-forcing-manifest-');
  const prefix = `upstream/${ready.model_id}/${ready.cycle_partition}/`, original = createWrfFixtureStore();
  const forcingCycle = '2026-11-12T18:00:00.000Z';
  let receiptReads = 0;
  const wrfStore: ForecastSourceStore = { ...original,
    async get(key, ...args) {
      if (key !== `${prefix}_ready.json`) return original.get(key, ...args);
      receiptReads++;
      return { bytes: Buffer.from(JSON.stringify({ ...ready, forcing_profile_id: 'dwd-icon-eu-v1', forcing_cycle_utc: forcingCycle })), etag: '' };
    } };
  const store = new MemoryStorage(), meta = new Map<string, Record<string, string>>();
  const baseGet = store.get.bind(store), baseHead = store.head.bind(store), basePut = store.put.bind(store);
  store.get = async (key, range, maxBytes, signal) => key.startsWith('upstream/') ? wrfStore.get(key, range, maxBytes, signal) : baseGet(key, range, maxBytes, signal);
  store.head = async key => { const found = await baseHead(key); return found ? { ...found, metadata: meta.get(key) } : null; };
  store.put = async (key, bytes, condition, _contentType?: string, _contentMd5?: string, metadata?: Record<string, string>) => {
    await basePut(key, bytes, condition);
    if (metadata) meta.set(key, metadata);
  };
  const product = WRF_ZARR_FIXTURE, provider = createWrfZarrProvider(product);
  const resolved = await provider.resolveRun!({ store, cacheDir: 'unused' });
  expect(resolved.forcingModel).toBe('icon-eu');
  expect(resolved.forcingCycle).toBe(forcingCycle);

  const mask = denseFixtureMask(product, product.grid);
  const wholeDomain = await syntheticWholeDomain(root, product);
  const mismatchRoot = await temp.dir('av-wrf-forcing-mismatch-');
  await expect(createBuildPlan({ out: mismatchRoot, cycle: resolved.cycle, product, mask, provider, wholeDomain, numericWind: true,
    sourcePin: resolved.sourcePin, forcingCycle: resolved.forcingCycle, forcingModel: 'gfs' }))
    .rejects.toThrow('forcingModel gfs differs from configured forcingModel icon-eu');

  const unconfigured = { ...product, forcingModel: undefined };
  const unconfiguredRoot = await temp.dir('av-wrf-forcing-unconfigured-');
  await expect(createBuildPlan({ out: unconfiguredRoot, cycle: resolved.cycle, product: unconfigured, mask, provider: createWrfZarrProvider(unconfigured),
    wholeDomain, numericWind: true, sourcePin: resolved.sourcePin, forcingModel: unconfigured.modelId }))
    .rejects.toThrow(`forcingModel ${unconfigured.modelId} differs from configured forcingModel none`);

  const plan = await createBuildPlan({ out: root, cycle: resolved.cycle, product, mask, provider, wholeDomain, numericWind: true, store });
  expect(plan.forcingModel).toBe('icon-eu');
  expect(plan.forcingCycle).toBe(forcingCycle);

  for (let shard = 0; shard < plan.groups.length; shard++) {
    await buildShard({ plan, shard, out: root, product, mask, provider, store });
  }
  const manifestPath = await finalizeBuild({ plan, out: root, product, mask, provider, store });
  const manifest = manifestV5Schema.parse(JSON.parse(await readFile(manifestPath, 'utf8')));
  expect(manifest.source.forcingModel).toBe('icon-eu');
  expect(manifest.source.forcingCycle).toBe(forcingCycle);

  const out = await temp.dir('av-wrf-serial-');
  const serial = { out, product, mask, provider, cycle: resolved.cycle, wholeDomain: await syntheticWholeDomain(out, product), numericWind: true };
  const pinned = { ...serial, sourceStore: store, sourcePin: resolved.sourcePin };
  const before = receiptReads;
  const path = await buildForecast(pinned);
  expect(receiptReads - before).toBe(1);
  const source = manifestV5Schema.parse(JSON.parse(await readFile(path, 'utf8'))).source;
  expect(source).toMatchObject({ forcingModel: manifest.source.forcingModel, forcingCycle: manifest.source.forcingCycle });

  const absent = await buildForecast({ ...serial, sourceStore: original });
  const fixtureSource = manifestV5Schema.parse(JSON.parse(await readFile(absent, 'utf8'))).source;
  expect(fixtureSource).not.toHaveProperty('forcingModel');
  expect(fixtureSource).not.toHaveProperty('forcingCycle');
  await expect(buildForecast({ ...pinned, product: unconfigured })).rejects.toThrow('forcingModel icon-eu differs from configured forcingModel none');

  await expect(verifyBuildReceipts(root, { ...manifest, source: { ...manifest.source, forcingModel: 'gfs' } }, store, undefined, { product, provider, mask }))
    .rejects.toThrow('Manifest forecast plan identity mismatch');
}, 30_000);
