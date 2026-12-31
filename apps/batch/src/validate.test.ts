import { waitFor } from '~tests/wait-for.js';
import { INDEXED_GRID, INDEXED_PRODUCT, SPLIT_PRODUCT } from '~tests/model-fixtures.js';
import { loadCoverage, describeCoverage } from './coverage.js';
import { Readable } from 'node:stream';
import { GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CELL_BYTES, TERRAIN_CLEARANCE_METHOD, createWholeDomainDescriptors, createRecipeIdentity, getBit, isCovered, setBit, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, terrainColumnMethodForProduct, validateSampleFlags, type CoverageMask, type ManifestV5, type ProductDefinition } from '@av/contracts';
import { PREPARED_TERRAIN_CELL_BYTES, PREPARED_TERRAIN_METHOD } from './terrain/sparse.js';
import { FIELD_CHUNK_BYTES, FIELD_ENCODINGS, WIND_FINE_TILE_SIZE, liftOverviewLayout, liftOverviewStrides, windFrameLayout, windLayout } from '@av/contracts/wind-data';
import { prepareShardedSamplePackLayout } from '@av/records/sample-pack';
import { resolveProductFrameHours, deriveFrame, type NormalizedFrame } from '@av/forecast';
import { sampleGrid } from '~tests/sample-grid.js';
import { packCells, unpackCells } from '~tests/science-fixtures.js';
import { fixtureManifestV5 } from '~tests/forecast-fixture.js';
import { testAuthority } from '~tests/batch-fixtures.js';
import { md5Etag } from '~tests/memory-storage.js';
import { forecastFrame } from './frame-build.js';
import { createShardedSamplePackWriter } from './sample-pack-v5.js';
import { validateBuild, validateSampleGroup } from './validate.js';
import { publish } from './publication.js';
import { r2Storage } from './storage.js';
import type { ObjectReceipt } from './immutable-upload.js';
import { runConcurrent } from './concurrent.js';
import { sha256 } from './local-file.js';
import { nativeSparseMask, writeNativeCoverage } from './whole-domain/coverage.js';
import { useTempDirs } from '~tests/temp-dirs.js';

const temp = useTempDirs();

describe('build provenance validation', () => {
  async function fixture(registered: ProductDefinition = INDEXED_PRODUCT, useAllHours = false) {
    const product = { ...registered, id: `${registered.id}-validation-fixture`, mapEndHour: undefined };
    const mask = await loadCoverage(product), cycle = '2026-10-30T00:00:00.000Z';
    const hours = useAllHours ? product.frameHours : resolveProductFrameHours(product, mask, cycle);
    const manifest = fixtureManifestV5({ model: product.modelId, cycle,
      descriptors: createWholeDomainDescriptors(product), recipe: createRecipeIdentity(product, 'a'.repeat(64)),
      frames: hours.map(hour => forecastFrame(cycle, hour, product.intervalHours)), layers: [...product.layers] });
    for (const surface of manifest.surfaces) surface.coverage.maxZoom = mask.maxZoom;
    const root = await temp.dir('av-validate-');
    const key = `builds/${manifest.model}/${manifest.buildId}/provenance.json`;
    const frames = await Promise.all(manifest.frames.map(async frame => {
      const hour = Number(frame.id.slice(1)), frameKey = `builds/${manifest.model}/${manifest.buildId}/provenance/${frame.id}.json`;
      const window = { start: frame.intervalStart, end: frame.intervalEnd };
      const chunk = Buffer.from(JSON.stringify({ version: 1, model: manifest.model, buildId: manifest.buildId, cycle: manifest.cycle,
        frame, hour, intervals: { profileTime: frame.validTime, fluxWindow: window, precipitationWindow: window }, receipt: {} }));
      await mkdir(dirname(join(root, frameKey)), { recursive: true });
      await writeFile(join(root, frameKey), chunk);
      return { frame: frame.id, hour, key: frameKey, bytes: chunk.byteLength, sha256: sha256(chunk) };
    }));
    const receipt = { version: 2, model: manifest.model, buildId: manifest.buildId, cycle: manifest.cycle, frames };
    const bytes = Buffer.from(JSON.stringify(receipt));
    manifest.source = { provider: 'fixture', provenanceKey: key, provenanceSha256: sha256(bytes) };
    await mkdir(dirname(join(root, key)), { recursive: true });
    await writeFile(join(root, key), bytes);
    return { root, manifest, mask, product, key, receipt };
  }

  it.each(['missing key', 'missing hash', 'wrong key', 'invalid hash'])('rejects an invalid reference: %s', async defect => {
    const { root, manifest, mask, product } = await fixture();
    if (defect === 'missing key') delete (manifest.source as Record<string, unknown>).provenanceKey;
    if (defect === 'missing hash') delete (manifest.source as Record<string, unknown>).provenanceSha256;
    if (defect === 'wrong key') manifest.source.provenanceKey = 'builds/gfs/another/provenance.json';
    if (defect === 'invalid hash') manifest.source.provenanceSha256 = 'invalid';
    await expect(validateBuild(root, manifest, mask, product)).rejects.toMatchObject(defect === 'wrong key' ? { message: 'Invalid provenance reference' } : { name: '$ZodError' });
  });

  it.each(['missing', 'corrupt'])('rejects the %s receipt itself, not a missing forecast artifact', async defect => {
    const { root, manifest, mask, product, key } = await fixture();
    if (defect === 'missing') await rm(join(root, key));
    else await writeFile(join(root, key), 'corrupt receipt');
    await expect(validateBuild(root, manifest, mask, product)).rejects.toMatchObject(defect === 'missing'
      ? { code: 'ENOENT', path: join(root, key) }
      : { message: `Invalid provenance hash ${key}` });
  });

  it.each(['cycle', 'model', 'buildId', 'version'] as const)('rejects a hash-valid wrong %s before reading artifacts', async field => {
    const { root, manifest, mask, product, key, receipt } = await fixture();
    const values = { cycle: '2026-10-29T00:00:00.000Z', model: 'hrrr', buildId: 'another', version: 99 };
    const bytes = Buffer.from(JSON.stringify({ ...receipt, [field]: values[field] }));
    manifest.source.provenanceSha256 = sha256(bytes);
    await writeFile(join(root, key), bytes);
    const expected = field === 'version'
      ? { name: '$ZodError', issues: expect.arrayContaining([expect.objectContaining({ path: ['version'] })]) }
      : { message: 'Provenance does not match manifest' };
    await expect(validateBuild(root, manifest, mask, product)).rejects.toMatchObject(expected);
  });

  it('rejects hash-valid invalid JSON before artifact reads', async () => {
    const { root, manifest, mask, product, key } = await fixture();
    const bytes = Buffer.from('not JSON');
    manifest.source.provenanceSha256 = sha256(bytes);
    await writeFile(join(root, key), bytes);
    await expect(validateBuild(root, manifest, mask, product)).rejects.toBeInstanceOf(SyntaxError);
  });

  it('admits valid sidecar provenance and continues to artifact validation', async () => {
    const { root, manifest, mask, product } = await fixture();
    await expect(validateBuild(root, manifest, mask, product)).rejects.toMatchObject({ code: 'ENOENT', path: join(root, manifest.surfaces[0]!.coverage.maskKey) });
  });

  it('rejects unfiltered night frames for a regional-daylight product', async () => {
    const { root, manifest, mask, product } = await fixture(SPLIT_PRODUCT, true);
    await expect(validateBuild(root, manifest, mask, product)).rejects.toThrow('Incomplete frame set');
  });

  it('rejects legacy inline provenance without the required immutable sidecar', async () => {
    const { root, manifest, mask, product, receipt } = await fixture();
    const raw = { ...manifest, source: { provider: 'noaa', frames: receipt.frames } };
    await expect(validateBuild(root, raw, mask, product)).rejects.toMatchObject({ name: '$ZodError' });
  });
});

describe('packed sample and concurrent archive validation', () => {
  it('drains started concurrent work before rejecting and stops dequeuing', async () => {
    let fail!: () => void, finish!: () => void, settled = false;
    const failure = new Promise<void>(resolve => { fail = resolve; });
    const completion = new Promise<void>(resolve => { finish = resolve; });
    const started: number[] = [];
    const work = runConcurrent([0, 1, 2, 3], 2, async item => {
      started.push(item);
      if (item === 0) { await failure; throw new Error('corrupt WebP'); }
      await completion;
    }).catch(error => { settled = true; return error; });
    await waitFor(() => expect(started).toEqual([0, 1]));
    fail(); await Promise.resolve(); await Promise.resolve();
    expect(settled).toBe(false);
    finish();
    expect(await work).toMatchObject({ message: 'corrupt WebP' });
    expect(started).toEqual([0, 1]);
  });

  it('admits derived halo cells but rejects true outsiders and preserves public coverage', async () => {
    const mask = await loadCoverage(INDEXED_PRODUCT), coverageHash = describeCoverage(mask, INDEXED_PRODUCT).hash;
    const hashes = [mask.output, mask.halo, mask.tiles].map(sha256);
    const { width, height } = INDEXED_GRID;
    let output = -1, halo = -1;
    for (let index = 100 * width; index < (height - 100) * width; index++) {
      const col = index % width;
      if (col > 0 && col < width - 1 && getBit(mask.output, index) && getBit(mask.halo, index + 1)) {
        output = index; halo = index + 1; break;
      }
    }
    expect(output).toBeGreaterThanOrEqual(0);
    const values = (n: number) => new Float32Array([n, n]);
    const missing = () => new Uint8Array(2);
    const input = { activeIndices: new Uint32Array([output, halo]), terrainM: values(0), surfacePressurePa: values(100000), temp2mK: values(293), specificHumidity2mKgKg: values(0.008), sensibleHeatFluxWm2: values(200), latentHeatFluxWm2: values(100), precipitationMmPerHour: new Float32Array([2, 4]), pressureLevelsHpa: [], hgtM: [], tempK: [], missing: { terrain: missing(), surfacePressure: missing(), temp2m: missing(), humidity2m: missing(), sensibleHeatFlux: missing(), latentHeatFlux: missing(), precipitation: missing(), hgt: [], temp: [] } } as unknown as NormalizedFrame;
    const field = deriveFrame(input, mask, { layers: ['precip-rate'] })['precip-rate']!;
    let outside = -1;
    for (let i = 0; i < width * height; i++) {
      if (i !== output && i !== halo && (getBit(mask.output, i) || getBit(mask.halo, i))) field.flags[i] = STATUS_UNAVAILABLE;
      if (outside < 0 && !getBit(mask.output, i) && !getBit(mask.halo, i)) outside = i;
    }
    expect(outside).toBeGreaterThanOrEqual(0);
    const dir = await temp.dir('av-validate-');
    const path = join(dir, 'samples.bin');
    await writeFile(path, packCells(field));
    const bytes = await readFile(path);
    expect(bytes.length).toBe(width * height * CELL_BYTES);
    expect(() => validateSampleFlags(bytes, width * height * CELL_BYTES, 'precip-rate', mask, path)).not.toThrow();
    const restored = unpackCells(bytes), lat = INDEXED_GRID.lat0 + Math.floor(output / width) * INDEXED_GRID.dy, lon = INDEXED_GRID.lon0 + (output % width) * INDEXED_GRID.dx;
    expect(isCovered(mask, lat, lon + 0.1)).toBe(true);
    const sample = sampleGrid(INDEXED_GRID, restored, lat, lon + 0.1, 'precip-rate', mask);
    expect(sample).toMatchObject({ status: STATUS_VALID, interpolated: true });
    expect(sample.value).toBeCloseTo(2.8);
    expect(isCovered(mask, lat, lon + 0.25)).toBe(false);
    expect(sampleGrid(INDEXED_GRID, restored, lat, lon + 0.25, 'precip-rate', mask).status).toBe(STATUS_OUTSIDE);
    bytes[outside * CELL_BYTES + 4] = STATUS_VALID;
    expect(() => validateSampleFlags(bytes, width * height * CELL_BYTES, 'precip-rate', mask, path)).toThrow('Sample coverage mismatch');
    bytes[outside * CELL_BYTES + 4] = STATUS_OUTSIDE;
    bytes[output * CELL_BYTES + 4] = STATUS_OUTSIDE;
    expect(() => validateSampleFlags(bytes, width * height * CELL_BYTES, 'precip-rate', mask, path)).toThrow('Sample coverage mismatch');
    expect([mask.output, mask.halo, mask.tiles].map(sha256)).toEqual(hashes);
    expect(describeCoverage(mask, INDEXED_PRODUCT).hash).toBe(coverageHash);
  });

  it('checks sparse records for invalid flags, coverage, length and digest', async () => {
    const root = await temp.dir('av-validate-pack-');
    const grid = { kind: 'regular-latlon' as const, earthRadiusM: 6371229, width: 4, height: 3, lon0: -180, lat0: 1, dx: 90, dy: -1, wrapLongitude: false };
    const mask: CoverageMask = { grid, output: new Uint8Array(2), halo: new Uint8Array(2), tiles: Uint8Array.of(1), maxZoom: 0 };
    setBit(mask.output, 0); setBit(mask.halo, 3);
    const coverage = nativeSparseMask(mask).coverage;
    const layout = prepareShardedSamplePackLayout(grid, coverage.blockIds, 1);
    const writer = createShardedSamplePackWriter(layout, coverage, { root, model: 'gfs', buildId: 'test', surfaceId: 'native' });
    const flags = new Uint8Array(12).fill(STATUS_OUTSIDE); flags[0] = 0; flags[3] = 0;
    await writer.writeChannel(0, { values: new Float32Array(12).fill(2), flags });
    const [shard] = await writer.finish();
    const path = join(root, shard!.key), original = await readFile(path);
    const descriptors = createWholeDomainDescriptors(INDEXED_PRODUCT);
    const validate = (sha256 = shard!.sha256, channels = 1) => validateSampleGroup(root, { grid, layers: ['precip-rate'] }, coverage, descriptors,
      { channels, shards: [{ ...shard!, sha256 }] });
    await expect(validate()).resolves.toBeUndefined();
    for (const [offset, flag, message] of [[4, 1, 'lift flags'], [9, 0, 'coverage'], [4, 128, 'lift flags']] as const) {
      const corrupt = Buffer.from(original); corrupt[offset] = flag; await writeFile(path, corrupt);
      await expect(validate(sha256(corrupt))).rejects.toThrow(message);
    }
    const corrupt = Buffer.from(original); corrupt.writeFloatLE(NaN, 0); await writeFile(path, corrupt);
    await expect(validate(sha256(corrupt))).rejects.toThrow('non-finite');
    await writeFile(path, original.subarray(0, -1));
    await expect(validate()).rejects.toThrow('changed length');
    await writeFile(path, original);
    await expect(validate('0'.repeat(64))).rejects.toThrow('hash');
    await expect(validate(undefined, 2)).rejects.toThrow('layout');
  });
});

describe('map-data single-listing verification across validateBuild and publish', () => {
  it('verifies 1,500+ map-data objects with 2 paged list calls per pass and 0 HEADs for them, stopping on any defect', async () => {
    const root = await temp.dir('av-validate-map-listing-');
    const grid = { kind: 'regular-latlon' as const, earthRadiusM: 6371229, width: 3, height: 1, lon0: 0, lat0: 0, dx: 1, dy: -1, wrapLongitude: false };
    const frameHours = Array.from({ length: 56 }, (_, i) => (i + 1) * 3);
    const product: ProductDefinition = {
      ...INDEXED_PRODUCT,
      id: `${INDEXED_PRODUCT.id}-map-listing-fixture`,
      grid,
      layers: ['precip-rate', 'usable-lift-msl', 'usable-lift-agl'],
      frameHours,
      mapEndHour: undefined,
      terrainSubdivisionFactor: 1
    };
    const mask: CoverageMask = { grid, output: Uint8Array.of(7), halo: Uint8Array.of(0), tiles: Uint8Array.of(1), maxZoom: 0 };
    const coverage = await writeNativeCoverage(root, { ...mask, bounds: product.bounds }, product);
    const cycle = '2026-10-30T00:00:00.000Z';
    const buildId = '20261030T060000Z-12345678-1234-4234-8234-123456789abc';
    const now = Date.parse('2026-10-30T06:01:00.000Z');
    const prefix = `builds/${product.modelId}/${buildId}`;
    const mapPrefix = `${prefix}/map-data/`;
    const frames = frameHours.map(hour => forecastFrame(cycle, hour, product.intervalHours));
    const nativeLayout = prepareShardedSamplePackLayout(grid, coverage.mask.coverage.blockIds, frames.length);
    const fineLayout = prepareShardedSamplePackLayout(grid, coverage.mask.coverage.blockIds, frames.length * 2);
    const sampleBytes = Buffer.alloc(nativeLayout.shards[0]!.byteLength);
    const fineSampleBytes = Buffer.alloc(fineLayout.shards[0]!.byteLength);
    const sampleKey = `${prefix}/surfaces/native/samples/g0-b0.bin`;
    const fineSampleKey = `${prefix}/surfaces/fine/samples/g0-b0.bin`;
    const base = fixtureManifestV5({
      model: product.modelId,
      buildId,
      cycle,
      createdAt: '2026-10-30T06:00:00.000Z',
      expiresAt: '2026-10-31T06:00:00.000Z',
      descriptors: createWholeDomainDescriptors(product),
      recipe: createRecipeIdentity(product, 'a'.repeat(64)),
      frames,
      layers: [...product.layers]
    });
    const stored = new Map<string, { bytes: Buffer; etag: string; size: number; metadata?: Record<string, string> }>();
    const receipts: ObjectReceipt[] = [];
    const putObject = (key: string, data: Uint8Array, metadata?: Record<string, string>, includeReceipt = true) => {
      const bytes = Buffer.from(data), etag = md5Etag(bytes), digest = sha256(bytes);
      stored.set(key, { bytes, etag, size: bytes.byteLength, metadata: metadata ?? { sha256: digest } });
      if (includeReceipt) receipts.push({ key, bytes: bytes.byteLength, sha256: digest, etag });
      return { bytes: bytes.byteLength, sha256: digest };
    };

    putObject(sampleKey, sampleBytes);
    putObject(fineSampleKey, fineSampleBytes);
    const provFrames = frames.map(frame => {
      const hour = Number(frame.id.slice(1)), key = `${prefix}/provenance/${frame.id}.json`;
      const window = { start: frame.intervalStart, end: frame.intervalEnd };
      const chunk = Buffer.from(JSON.stringify({ version: 1, model: product.modelId, buildId, cycle, frame, hour,
        intervals: { profileTime: frame.validTime, fluxWindow: window, precipitationWindow: window }, receipt: {} }));
      return { frame: frame.id, hour, key, ...putObject(key, chunk) };
    });
    const provKey = `${prefix}/provenance.json`;
    const provBytes = Buffer.from(JSON.stringify({ version: 2, model: product.modelId, buildId, cycle, frames: provFrames }));
    await mkdir(dirname(join(root, provKey)), { recursive: true });
    await writeFile(join(root, provKey), provBytes);

    const cells = coverage.mask.coverage.offsets[coverage.mask.coverage.blockIds.length]!;
    const dataId = 'b'.repeat(64), gridHash = coverage.descriptor.gridHash;
    const terrainPrefix = `terrain/prepared/${sha256(Buffer.from(JSON.stringify({ dataId, gridHash, method: PREPARED_TERRAIN_METHOD, coverageHash: coverage.hash, layoutVersion: 1, oceanCoverage: 'verified', sourceIntegrity: 'sha256-before-sampling-v1' })))}`;
    const elevKey = `${terrainPrefix}/elevation-0.f32`, validKey = `${terrainPrefix}/valid-0.u8`, terrainKey = `${terrainPrefix}/manifest.json`;
    const elevBytes = Buffer.alloc(cells * 4), validBytes = Buffer.alloc(cells, 1);
    const terrainDescriptor = Buffer.from(JSON.stringify({
      version: 2, dataId, method: PREPARED_TERRAIN_METHOD, grid, gridHash, coverageHash: coverage.hash, layoutVersion: 1,
      oceanCoverage: 'verified', sourceIntegrity: 'sha256-before-sampling-v1', cells,
      source: { id: 'copernicus-glo90-2021', release: '2021', units: 'm', verticalDatum: 'EGM2008', surface: 'DSM', horizontalCrs: 'EPSG:4326' },
      files: {
        elevationM: [{ key: elevKey, bytes: elevBytes.length, sha256: sha256(elevBytes) }],
        valid: [{ key: validKey, bytes: validBytes.length, sha256: sha256(validBytes) }]
      }
    }));
    for (const [k, b] of [[elevKey, elevBytes], [validKey, validBytes], [terrainKey, terrainDescriptor]] as const) {
      await mkdir(dirname(join(root, k)), { recursive: true });
      await writeFile(join(root, k), b);
    }
    const terrainRef = { dataId, key: terrainKey, sha256: sha256(terrainDescriptor), verticalDatum: 'EGM2008' as const, surface: 'DSM' as const, gridHash: coverage.descriptor.gridHash, coverageHash: coverage.hash, layoutVersion: 1 as const };

    const windLay = windLayout(grid.width, grid.height, 16, 1), fineLay = windLayout(grid.width, grid.height, WIND_FINE_TILE_SIZE);
    const liftStrides = liftOverviewStrides(grid);
    const fieldSpecs = Object.entries(FIELD_ENCODINGS).slice(0, 10) as Array<[string, { scale: number; offset: number }]>;
    const wChunk = new Uint8Array(windLay.chunkBytes), wIdx = Buffer.from(sha256(wChunk), 'hex');
    const fChunk = new Uint8Array(fineLay.chunkBytes), fIdx = Buffer.from(sha256(fChunk), 'hex');
    const fieldChunk = new Uint8Array(FIELD_CHUNK_BYTES), fieldIdx = Buffer.from(sha256(fieldChunk), 'hex');
    let layoutBytes: Buffer | undefined;
    const frameRefs = frames.map(frame => {
      const dir = `${prefix}/map-data/${frame.id}`;
      const wBinRef = putObject(`${dir}/wind-0.bin`, wChunk), wIdxRef = putObject(`${dir}/wind-0.idx`, wIdx);
      const fBinRef = putObject(`${dir}/fine-0.bin`, fChunk), fIdxRef = putObject(`${dir}/fine-0.idx`, fIdx);
      const lift = liftStrides.map(stride => {
        const { total, chunkBytes } = liftOverviewLayout(grid, stride);
        const lBin = new Uint8Array(total * chunkBytes), lIdx = new Uint8Array(total * 32);
        const lBinRef = putObject(`${dir}/lift-${stride}-0.bin`, lBin), lIdxRef = putObject(`${dir}/lift-${stride}-0.idx`, lIdx);
        return { stride, shards: [{ ...lBinRef, indexSha256: lIdxRef.sha256, count: total }] };
      });
      const fields = fieldSpecs.map(([layer, encoding]) => {
        const binRef = putObject(`${dir}/field-${layer}-0.bin`, fieldChunk);
        const idxRef = putObject(`${dir}/field-${layer}-0.idx`, fieldIdx);
        return { layer, scale: encoding.scale, offset: encoding.offset, levels: [{ stride: 1 }], shards: [{ ...binRef, indexSha256: idxRef.sha256, count: 1 }] };
      });
      const descriptor = {
        version: 5 as const, frame: frame.id, levels: 1, tileSize: 16, fineTileSize: WIND_FINE_TILE_SIZE as 64,
        wind: [{ ...wBinRef, indexSha256: wIdxRef.sha256, count: windLay.count }],
        fine: [{ ...fBinRef, indexSha256: fIdxRef.sha256, count: fineLay.count }],
        lift,
        fields
      };
      layoutBytes ??= Buffer.from(JSON.stringify(windFrameLayout(descriptor)));
      const descBytes = Buffer.from(JSON.stringify(descriptor));
      return { id: frame.id, ...putObject(`${dir}.json`, descBytes) };
    });
    const layoutRef = putObject(`${mapPrefix}layout.json`, layoutBytes!);
    const mapRoot = Buffer.from(JSON.stringify({ version: 1, model: product.modelId, buildId, layout: layoutRef, frames: frameRefs }));
    const mapDataRef = putObject(`${prefix}/map-data.json`, mapRoot);
    const mapObjectKeys = [...stored.keys()].filter(key => key.startsWith(mapPrefix));
    expect(mapObjectKeys.length).toBeGreaterThanOrEqual(1500);

    const manifest: ManifestV5 = {
      ...base,
      source: { provider: 'fixture', provenanceKey: provKey, provenanceSha256: sha256(provBytes), terrain: { dataId, key: terrainKey, sha256: terrainRef.sha256, arrayBytes: cells * PREPARED_TERRAIN_CELL_BYTES } },
      tool: { ...base.tool, terrainMethod: terrainColumnMethodForProduct(product).id, terrainClearance: TERRAIN_CLEARANCE_METHOD.id },
      surfaces: [{
        id: 'native', kind: 'native', grid, gridHash: coverage.descriptor.gridHash, layers: ['precip-rate'],
        coverage: { id: product.coverageId, hash: coverage.hash, maskKey: `coverage/${coverage.hash}/manifest.json`, maxZoom: mask.maxZoom, gridHash: coverage.descriptor.gridHash },
        samples: {
          format: 'frame-group-block-shards-v1', blockSize: 16, channelOrder: 'frame-then-layer',
          blockCount: nativeLayout.shards[0]!.blockCount, storedCells: nativeLayout.storedCells, channelCount: frames.length,
          coverageHash: coverage.hash,
          shards: [{ group: 0, firstFrame: 0, frameCount: frames.length, blockShard: 0, firstBlock: 0,
            blockCount: nativeLayout.shards[0]!.blockCount, storedCells: nativeLayout.storedCells,
            bytes: sampleBytes.byteLength, key: sampleKey, sha256: sha256(sampleBytes) }]
        }
      }, {
        id: 'fine', kind: 'fine', grid, gridHash: coverage.descriptor.gridHash, layers: ['usable-lift-msl', 'usable-lift-agl'],
        coverage: { id: product.coverageId, hash: coverage.hash, maskKey: `coverage/${coverage.hash}/manifest.json`, maxZoom: mask.maxZoom, gridHash: coverage.descriptor.gridHash },
        samples: {
          format: 'frame-group-block-shards-v1', blockSize: 16, channelOrder: 'frame-then-layer',
          blockCount: fineLayout.shards[0]!.blockCount, storedCells: fineLayout.storedCells, channelCount: frames.length * 2,
          coverageHash: coverage.hash,
          shards: [{ group: 0, firstFrame: 0, frameCount: frames.length, blockShard: 0, firstBlock: 0,
            blockCount: fineLayout.shards[0]!.blockCount, storedCells: fineLayout.storedCells,
            bytes: fineSampleBytes.byteLength, key: fineSampleKey, sha256: sha256(fineSampleBytes) }]
        },
        terrain: terrainRef
      }],
      mapData: mapDataRef
    };
    await writeFile(join(root, 'plan.json'), JSON.stringify({
      version: 2, model: product.modelId, buildId, cycle, createdAt: manifest.createdAt, deadlineAt: '2026-10-30T09:00:00.000Z',
      coverageHash: coverage.hash, providerId: 'fixture',
      wholeDomain: {
        k: 1, nativeCoverageHash: coverage.hash,
        fineCoverage: { id: product.coverageId, hash: coverage.hash, maskKey: `coverage/${coverage.hash}/manifest.json`, maxZoom: mask.maxZoom, gridHash: coverage.descriptor.gridHash },
        terrain: { key: terrainKey, sha256: terrainRef.sha256, bytes: terrainDescriptor.byteLength, arrayBytes: cells * PREPARED_TERRAIN_CELL_BYTES }
      },
      preparation: { elapsedMs: 1, peakRssBytes: 1 },
      recipe: manifest.recipe,
      execution: { zoom: 0, workers: 1 },
      numericWind: true,
      groups: [frameHours]
    }));

    const lists: string[] = [];
    const heads: string[] = [];
    let activeProv = 0, peakProv = 0, activeDesc = 0, peakDesc = 0;
    const lastModified = new Date(now);
    const sendSpy = vi.spyOn(S3Client.prototype, 'send').mockImplementation(async command => {
      if (command instanceof ListObjectsV2Command) {
        const listPrefix = command.input.Prefix ?? '';
        lists.push(listPrefix);
        const matching = [...stored.entries()].filter(([key]) => key.startsWith(listPrefix)).sort(([a], [b]) => a.localeCompare(b));
        const start = Number(command.input.ContinuationToken ?? 0);
        const slice = matching.slice(start, start + 1000);
        const next = start + slice.length;
        return {
          Contents: slice.map(([Key, item]) => ({ Key, Size: item.size, ETag: item.etag, LastModified: lastModified })),
          IsTruncated: next < matching.length,
          NextContinuationToken: next < matching.length ? String(next) : undefined
        } as never;
      }
      if (command instanceof HeadObjectCommand) {
        const key = command.input.Key!;
        heads.push(key);
        const item = stored.get(key);
        if (!item) throw Object.assign(new Error('NotFound'), { $metadata: { httpStatusCode: 404 } });
        return { ContentLength: item.size, ETag: item.etag, Metadata: item.metadata } as never;
      }
      if (command instanceof GetObjectCommand) {
        const key = command.input.Key!;
        const isProv = key.includes('/provenance/f'), isDesc = key.startsWith(mapPrefix) && key.endsWith('.json') && !key.endsWith('/layout.json');
        if (isProv) { activeProv++; peakProv = Math.max(peakProv, activeProv); }
        if (isDesc) { activeDesc++; peakDesc = Math.max(peakDesc, activeDesc); }
        try {
          if (isProv || isDesc) await new Promise(resolve => { setImmediate(resolve); });
          const item = stored.get(key);
          if (!item) throw Object.assign(new Error('NoSuchKey'), { $metadata: { httpStatusCode: 404 } });
          const range = command.input.Range?.match(/^bytes=(\d+)-(\d+)$/);
          const body = range ? item.bytes.subarray(Number(range[1]), Number(range[2]) + 1) : item.bytes;
          return { ContentLength: body.byteLength, ETag: item.etag, Body: Readable.from([body]) } as never;
        } finally {
          if (isProv) activeProv--;
          if (isDesc) activeDesc--;
        }
      }
      if (command instanceof PutObjectCommand) {
        const key = command.input.Key!;
        const bytes = Buffer.from(command.input.Body as Uint8Array);
        stored.set(key, { bytes, etag: md5Etag(bytes), size: bytes.byteLength, metadata: command.input.Metadata });
        return {} as never;
      }
      throw new Error(`Unexpected S3 command: ${command.constructor.name}`);
    });

    try {
      const store = r2Storage({ CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef', R2_ACCESS_KEY_ID: 'a', R2_SECRET_ACCESS_KEY: 's', R2_BUCKET: 'b' });
      const authority = testAuthority();

      // Pass 1: validateBuild lists map-data/ in 2 pages with 0 HEADs for map-data/, reading provenance and descriptors concurrently.
      const validated = await validateBuild(root, manifest, mask, product, { store, objects: receipts });
      expect(lists).toEqual([mapPrefix, mapPrefix]);
      expect(heads.filter(key => key.startsWith(mapPrefix))).toEqual([]);
      expect(heads).toContain(sampleKey);
      expect(heads).toContain(`${prefix}/map-data.json`);
      expect(peakProv).toBeGreaterThan(1);
      expect(peakProv).toBeLessThanOrEqual(8);
      expect(peakDesc).toBeGreaterThan(1);
      expect(peakDesc).toBeLessThanOrEqual(8);

      // Pass 2: publish (verifyRemoteWind) lists map-data/ in 2 pages with 0 HEADs for map-data/.
      lists.length = 0; heads.length = 0;
      await publish(store, root, manifest, { authority, now: () => now, validated, receiptsOnly: true, publishNumericWind: true });
      expect(lists).toEqual([mapPrefix, mapPrefix]);
      expect(heads.filter(key => key.startsWith(mapPrefix))).toEqual([]);

      // Each defect under map-data/ stops publication (and validateBuild).
      const targetKey = `${mapPrefix}${frames[0]!.id}/wind-0.bin`;
      const original = stored.get(targetKey)!;
      const resetPointer = () => { stored.delete(`catalog/${product.modelId}/latest.json`); stored.delete(`${prefix}/manifest.json`); stored.delete(provKey); };
      for (const [defect, mutate, restore, expectedError] of [
        ['missing key', () => stored.delete(targetKey), () => stored.set(targetKey, original), 'Remote object receipt mismatch'],
        ['another size', () => stored.set(targetKey, { ...original, size: original.size + 1 }), () => stored.set(targetKey, original), 'Remote object receipt mismatch'],
        ['another ETag', () => stored.set(targetKey, { ...original, etag: '"different"' }), () => stored.set(targetKey, original), 'Remote object receipt mismatch'],
        ['unexpected extra key', () => stored.set(`${mapPrefix}stray.bin`, { bytes: Buffer.of(1), etag: '"stray"', size: 1 }), () => stored.delete(`${mapPrefix}stray.bin`), 'Unexpected remote object']
      ] as const) {
        resetPointer();
        mutate();
        try {
          await expect(validateBuild(root, manifest, mask, product, { store, objects: receipts }), `validateBuild: ${defect}`).rejects.toThrow(expectedError);
          await expect(publish(store, root, manifest, { authority, now: () => now, validated, receiptsOnly: true, publishNumericWind: true }), `publish: ${defect}`).rejects.toThrow(expectedError);
        } finally {
          restore();
        }
      }
    } finally {
      sendSpy.mockRestore();
    }
  });
});
