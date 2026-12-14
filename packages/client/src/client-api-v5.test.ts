import { INDEXED_PRODUCT } from '../../../tests/model-fixtures.js';
import { describe, expect, it, vi } from 'vitest';
import { ApiClient, ExpiredBuildError, InvalidApiResponseError } from './index';
import { createWholeDomainDescriptors, createRecipeIdentity, manifestV5Schema, sampleResponseV5Schema, LIFT_METHOD,
  computeFreshness, latestV5Schema, profileResponseSchema, renderedLayers, estimateProfileResponseBytes, MAX_POINT_RESPONSE_BYTES,
  type LayerId, type ManifestV5, type ProfileResponse } from '@av/contracts';
import { deriveSoaringViews } from '@av/soaring';
import { profileRecordBytes } from '@av/forecast';
import { jsonResponse } from '../../../tests/client-fetch.js';
import { fixtureLatest, rasterFreeManifest } from '../../../tests/forecast-fixture.js';

const expiresAt = '2026-11-02T00:00:00.000Z';
const created = '2026-11-01T00:00:00.000Z';
const buildId = '20261101T000000Z-12345678-1234-4234-8234-123456789abc';
const prefix = `builds/gfs/${buildId}`;
const hash = (char: string) => char.repeat(64);
const gridHash = hash('1');
const descriptors = createWholeDomainDescriptors(INDEXED_PRODUCT, { legacyLiftDelivery: true });

const manifest: ManifestV5 = manifestV5Schema.parse({
  version: 5, model: 'gfs', buildId, cycle: created, createdAt: created, expiresAt,
  descriptors, recipe: createRecipeIdentity(INDEXED_PRODUCT, hash('a')),
  method: { id: [...new Set(INDEXED_PRODUCT.layers.map(layer => descriptors.layers[layer].methodId))].join('+'), hash: hash('a') },
  frames: [{ id: 'h001', validTime: created, intervalStart: '2026-10-31T23:00:00.000Z', intervalEnd: created }],
  layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate'],
  artifacts: (['usable-lift-msl', 'usable-lift-agl'] as LayerId[]).map(layer => ({ layer, frame: 'h001', tilesKey: `${prefix}/${layer}/h001.pmtiles`, tilesSha256: hash('b') })),
  surfaces: [
    {
      id: 'fine', kind: 'fine', grid: { kind: 'regular-latlon', width: 2, height: 2, lon0: 0, lat0: 1, dx: 1, dy: -1, wrapLongitude: false, earthRadiusM: 6371229 }, gridHash,
      coverage: { id: 'fine-mask', hash: hash('c'), maskKey: `coverage/${hash('c')}/manifest.json`, maxZoom: 0, gridHash },
      layers: ['usable-lift-msl', 'usable-lift-agl'],
      samples: { format: 'frame-group-block-shards-v1', blockSize: 16, channelOrder: 'frame-then-layer', channelCount: 2, coverageHash: hash('c'), blockCount: 1, storedCells: 1, shards: [{ group: 0, firstFrame: 0, frameCount: 1, blockShard: 0, firstBlock: 0, blockCount: 1, storedCells: 1, bytes: 10, key: `${prefix}/surfaces/fine/samples/g0-b0.bin`, sha256: hash('d') }] },
      terrain: { dataId: hash('d'), key: `terrain/prepared/${hash('d')}/manifest.json`, sha256: hash('d'), verticalDatum: 'EGM2008', surface: 'DSM', gridHash, coverageHash: hash('c'), layoutVersion: 1 }
    },
    {
      id: 'native', kind: 'native', grid: { kind: 'regular-latlon', width: 2, height: 2, lon0: 0, lat0: 1, dx: 1, dy: -1, wrapLongitude: false, earthRadiusM: 6371229 }, gridHash,
      coverage: { id: 'native-mask', hash: hash('e'), maskKey: `coverage/${hash('e')}/manifest.json`, maxZoom: 0, gridHash },
      layers: ['precip-rate'],
      samples: { format: 'frame-group-block-shards-v1', blockSize: 16, channelOrder: 'frame-then-layer', channelCount: 1, coverageHash: hash('e'), blockCount: 1, storedCells: 1, shards: [{ group: 0, firstFrame: 0, frameCount: 1, blockShard: 0, firstBlock: 0, blockCount: 1, storedCells: 1, bytes: 5, key: `${prefix}/surfaces/native/samples/g0-b0.bin`, sha256: hash('f') }] }
    }
  ],
  source: { provider: 'NOAA', provenanceKey: `${prefix}/provenance.json`, provenanceSha256: hash('a') },
  tool: { useStoredMslNoLift: true }, palettes: ['lift'], metrics: {}
});

function latestPayload() {
  return latestV5Schema.parse({
    pointer: { version: 1, model: 'gfs', latestBuildId: buildId, retained: [{ buildId, manifestKey: `${prefix}/manifest.json`, cycle: created, expiresAt }] },
    manifest,
    templates: Object.fromEntries(renderedLayers(manifest.layers, manifest.descriptors.layers).map(layer => [layer, `https://api.test/tiles/gfs/${buildId}/${layer}/{frame}/{z}/{x}/{y}.webp`])),
    freshness: computeFreshness(manifest, Date.parse(created))
  });
}

function nativeLatestPayload(includeTemplate = false) {
  const payload = latestPayload(), extended = structuredClone(manifest);
  const product = { ...INDEXED_PRODUCT, layers: [...INDEXED_PRODUCT.layers, 'thermal-velocity' as const] };
  extended.descriptors = createWholeDomainDescriptors(product, { legacyLiftDelivery: true });
  extended.layers.push('thermal-velocity');
  extended.method.id = [...new Set(extended.layers.map(layer => extended.descriptors.layers[layer].methodId))].join('+');
  const native = extended.surfaces.find(surface => surface.kind === 'native')!;
  native.layers.push('thermal-velocity'); native.samples.channelCount++;
  native.samples.shards[0].bytes *= 2;
  payload.manifest = manifestV5Schema.parse(extended);
  if (includeTemplate) payload.templates!['thermal-velocity'] = 'https://api.test/should-not-render/{frame}/{z}/{x}/{y}.webp';
  return payload;
}

function profileLatestPayload(frameCount = 1, levelCount = 3) {
  const payload = nativeLatestPayload(), extended = payload.manifest!;
  if (extended.version !== 5) throw new Error('Expected a v5 fixture');
  const first = extended.frames[0]!, archives = extended.artifacts, start = Date.parse(first.validTime);
  extended.frames = Array.from({ length: frameCount }, (_, index) => {
    const validTime = new Date(start + index * 3_600_000).toISOString();
    return { ...first, id: `h${String(index + 1).padStart(3, '0')}`, validTime, intervalStart: new Date(start + (index - 1) * 3_600_000).toISOString(), intervalEnd: validTime };
  });
  extended.mapFrameCount = Math.min(24, frameCount);
  extended.artifacts = extended.frames.slice(0, extended.mapFrameCount).flatMap(frame => archives.map(artifact => ({ ...artifact, frame: frame.id, tilesKey: `${prefix}/${artifact.layer}/${frame.id}.pmtiles` })));
  for (const surface of extended.surfaces) {
    const count = surface.kind === 'fine' ? extended.mapFrameCount : frameCount;
    surface.samples.channelCount *= count; surface.samples.shards[0].frameCount = count; surface.samples.shards[0].bytes *= count;
  }
  const native = extended.surfaces.find(surface => surface.kind === 'native')!;
  const recordBytes = profileRecordBytes(levelCount);
  native.profiles = {
    format: 'native-column-profile-v1', blockSize: 16, levelCount, recordBytes,
    coverageHash: native.coverage.hash, blockCount: 1, storedCells: 1,
    groups: Array.from({ length: Math.ceil(frameCount / 16) }, (_, group) => {
      const count = Math.min(16, frameCount - group * 16);
      return { firstFrame: group * 16, frameCount: count, shards: [{ firstBlock: 0, blockCount: 1, storedCells: 1, bytes: count * recordBytes, key: `${prefix}/surfaces/native/profiles/g${group}-b0.bin`, sha256: hash('a') }] };
    })
  };
  extended.tool = { ...extended.tool, profileDewpointReference: 'liquid-vapor-pressure' };
  payload.manifest = manifestV5Schema.parse(extended);
  return payload;
}

function profilePayload(): ProfileResponse {
  const pinned = profileLatestPayload().manifest!;
  return profileResponseSchema.parse({
    version: 1, model: 'gfs', buildId, cycle: created, createdAt: created, expiresAt, lat: 0.5, lon: 0.5,
    method: pinned.method, source: pinned.source, cell: { index: 2, lat: 0, lon: 0, surfaceId: 'native' },
    frames: pinned.frames.map(frame => ({ ...frame, layers: {
      'precip-rate': { value: 0, status: 'valid', support: 0, interpolated: false, surfaceId: 'native' },
      'thermal-velocity': { value: 0.5, status: 'valid', support: 0, interpolated: false, surfaceId: 'native' }
    }, profile: { modelTerrainM: 100, surfacePressureHpa: 990, status: 'valid', levels: [
      { pressureHpa: 975, heightM: 200, temperatureC: 20, dewPointC: 10, uWindMps: 2, vWindMps: -3, omegaPaS: null },
      { pressureHpa: 925, heightM: 700, temperatureC: 16, dewPointC: null, uWindMps: null, vWindMps: null, omegaPaS: -0.2 }
    ] }, derived: { ...deriveSoaringViews({}), mixedLayerLclM: null, effectiveCloudLimitM: null } }))
  });
}

function samplePayload() {
  return sampleResponseV5Schema.parse({
    version: 5, model: 'gfs', buildId, lat: 0.5, lon: 0.5, method: manifest.method, source: manifest.source, expiresAt,
    surfaces: manifest.surfaces.map(({ id, kind, layers, coverage }) => ({ id, kind, layers, coverage })),
    frames: manifest.frames.map(frame => ({ ...frame, layers: {
      'usable-lift-msl': { value: 310, status: 'valid', support: 4, interpolated: false, surfaceId: 'fine' },
      'usable-lift-agl': { value: 610, status: 'valid', support: 8, interpolated: false, surfaceId: 'fine' },
      'precip-rate': { value: 7, status: 'valid', support: 0, interpolated: false, surfaceId: 'native' }
    } }))
  });
}


interface ExtendedManifest {
  frames: Array<Record<string, unknown> & { id: string }>;
  layers: string[];
  method: { id: string; hash: string };
  source: ManifestV5['source'];
  descriptors: {
    layers: Record<string, { methodId: string } & Record<string, unknown>>;
    methods: Record<string, { id?: string; outputs: string[] } & Record<string, unknown>>;
  };
  surfaces: Array<{
    id: string; kind: string; layers: string[];
    coverage: { id: string; hash: string; maskKey: string; maxZoom: number; gridHash?: string };
    samples: { channelCount: number; storedCells: number; shards: Array<{ bytes: number }> };
  }>;
}

function appendScalar(source: { manifest?: unknown }, mode: 'shared' | 'own') {
  const payload = structuredClone(source) as { manifest: ExtendedManifest };
  const manifest = payload.manifest, id = 'visibility-m';
  const precipMethod = manifest.descriptors.layers['precip-rate']!.methodId;
  const methodId = mode === 'own' ? 'native-middle-cloud-v1' : precipMethod;
  if (mode === 'own') manifest.descriptors.methods[methodId] = { ...structuredClone(manifest.descriptors.methods[precipMethod]!), id: methodId, outputs: [id] };
  else manifest.descriptors.methods[precipMethod]!.outputs.push(id);
  manifest.descriptors.layers[id] = {
    ...structuredClone(manifest.descriptors.layers['precip-rate']!), id, label: 'Middle cloud', quantity: 'cloud-cover-middle', units: '%',
    methodId, delivery: 'samples-only', palette: undefined, definition: { version: 1, id: 'sample-middle-cloud-v1', kind: 'cloud-cover' }
  };
  manifest.layers.push(id);
  const native = manifest.surfaces.find(surface => surface.kind === 'native')!;
  native.layers.push(id);
  const channels = manifest.frames.length * native.layers.length;
  native.samples.channelCount = channels;
  native.samples.shards[0]!.bytes = native.samples.storedCells * channels * 5;
  manifest.method.id = [...new Set(manifest.layers.map(layer => manifest.descriptors.layers[layer]!.methodId))].join('+');
  return payload;
}

function extendedSample(manifest: ExtendedManifest, layers: readonly string[], point = { lat: 0.5, lon: 0.5 }, frames?: readonly string[]) {
  const selected = frames ? manifest.frames.filter(frame => frames.includes(frame.id)) : manifest.frames;
  return {
    version: 5 as const, model: 'gfs' as const, buildId, lat: point.lat, lon: point.lon, expiresAt,
    method: { ...manifest.method }, source: manifest.source,
    surfaces: manifest.surfaces.map(({ id, kind, layers: surfaceLayers, coverage }) => ({ id, kind, layers: [...surfaceLayers], coverage: { ...coverage } })),
    frames: selected.map(frame => ({ ...frame, layers: Object.fromEntries(layers.map(layer => [layer, {
      value: layer === 'precip-rate' ? 7 : 1, status: 'valid' as const, support: 0, interpolated: false,
      surfaceId: manifest.surfaces.find(surface => surface.layers.includes(layer))?.id ?? 'native'
    }])) }))
  };
}

function extendedProfile(manifest: ExtendedManifest) {
  const body = profilePayload();
  body.method = { ...manifest.method };
  for (const frame of body.frames) delete frame.layers['thermal-velocity'];
  return body;
}

function extendedFetch(payload: { manifest: ExtendedManifest }, profile?: ReturnType<typeof profilePayload>) {
  return vi.fn<typeof fetch>(async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/catalog')) return jsonResponse({ models: [{ model: 'gfs', available: true, surfaces: payload.manifest.surfaces.map(({ id, kind, layers, coverage }) => ({ id, kind, layers, coverage })) }] });
    if (url.pathname.endsWith('/latest')) return jsonResponse(payload);
    const layers = url.searchParams.get('layers')?.split(',') ?? [];
    const frame = url.searchParams.get('frame')?.split(',') ?? [];
    if (url.pathname.endsWith('/profile')) return jsonResponse(profile);
    const points = url.searchParams.get('points')?.split(';').map(pair => {
      const [lat, lon] = pair.split(',').map(Number);
      return { lat: lat!, lon: lon! };
    });
    if (points) return jsonResponse({ version: 1, model: 'gfs', buildId, expiresAt, points: points.map((point, index) => ({ index, sample: extendedSample(payload.manifest, layers, point, frame) })) });
    return jsonResponse(extendedSample(payload.manifest, layers, { lat: Number(url.searchParams.get('lat')), lon: Number(url.searchParams.get('lon')) }, frame));
  });
}

const apiWith = (fetchImpl: typeof fetch, options: { retryDelayMs?: number } = {}) => new ApiClient({ baseUrl: 'https://api.test', fetchImpl, now: () => Date.parse(created), ...options });
/** Answers `/latest` with `payload` and every other request with `body()`. */
const latestOr = (payload: unknown, body: () => unknown) => vi.fn<typeof fetch>(async input => jsonResponse(String(input).includes('/latest') ? payload : body()));
const request = { lat: 0.5, lon: 0.5, frames: ['h001'] as const, layers: ['precip-rate'] as const };
function client(payload: () => unknown = latestPayload) {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse(payload()));
  return { fetchImpl, client: apiWith(fetchImpl) };
}

describe('ApiClient v5 pinning', () => {
  it.each([false, true])('pins sample-only native channels without exposing their raster templates (%s)', async includeTemplate => {
    const { client: api } = client(() => nativeLatestPayload(includeTemplate));
    const build = await api.latest('gfs');
    expect(build.manifest.layers).toContain('thermal-velocity');
    expect(build.templates).not.toHaveProperty('thermal-velocity');
    expect(Object.keys(build.templates)).toEqual(['usable-lift-msl', 'usable-lift-agl']);
  });

  it.each(['shared', 'own'] as const)('samples a known field from a publication that appends a sample-only scalar (%s)', async mode => {
    const payload = appendScalar(mode === 'own' ? profileLatestPayload() : latestPayload(), mode);
    const profile = mode === 'own' ? extendedProfile(payload.manifest) : undefined;
    const fetchImpl = extendedFetch(payload, profile);
    const api = apiWith(fetchImpl);
    const catalog = await api.catalog();
    expect(JSON.stringify(catalog)).not.toContain('visibility-m');
    const build = await api.latest('gfs');
    expect(build.manifest.layers).toContain('precip-rate');
    expect(build.manifest.layers).not.toContain('visibility-m');
    expect(build.extraScalars?.[0]).toMatchObject({ id: 'visibility-m', surfaceId: 'native' });
    if (mode === 'own') {
      expect(build.publication?.method.id).toContain('native-middle-cloud-v1');
      expect(build.manifest.method.id).not.toContain('native-middle-cloud-v1');
    } else expect(build.publication?.method.id).toBe(build.manifest.method.id);
    expect((await api.sample(build, request)).frames[0]?.layers['precip-rate']).toMatchObject({ value: 7, surfaceId: 'native' });
    expect((await api.samples(build, { points: [{ lat: 0.5, lon: 0.5 }], frames: ['h001'], layers: ['precip-rate'] })).points[0]?.sample.frames[0]?.layers['precip-rate']?.value).toBe(7);
    expect((await api.fieldSeries(build, request)).frames.map(frame => frame.id)).toEqual(['h001']);
    if (mode === 'own') expect((await api.profile(build, request)).method.id).toBe(build.publication?.method.id);
    else expect((await api.pointSeries(build, { lat: 0.5, lon: 0.5 }).load('day')).frames[0]?.layers['precip-rate']?.status).toBe('valid');
    expect(fetchImpl.mock.calls.some(([input]) => String(input).includes('/sample'))).toBe(true);
  });

  it('rejects an extended sample whose published method, surfaces, or build differ', async () => {
    const payload = appendScalar(latestPayload(), 'own');
    let body = extendedSample(payload.manifest, ['precip-rate']);
    const api = apiWith(latestOr(payload, () => body)), build = await api.latest('gfs');
    const edits: [(sample: typeof body) => void, RegExp][] = [
      [sample => { sample.method = build.manifest.method; }, /method/], [sample => { sample.method = { ...sample.method, hash: hash('9') }; }, /method/],
      [sample => { sample.surfaces[0]!.coverage.maxZoom = 1; }, /surfaces/], [sample => { sample.buildId = 'other-build'; }, /pinned build/]
    ];
    for (const [edit, error] of edits) {
      body = extendedSample(payload.manifest, ['precip-rate']); edit(body);
      await expect(api.sample(build, request)).rejects.toThrow(error);
    }
    body = extendedSample(payload.manifest, ['precip-rate']);
    expect((await api.sample(build, request)).frames[0]?.layers['precip-rate']?.value).toBe(7);
  });

  it('rejects an extended publication whose original dimensions or method identity are wrong', async () => {
    const payload = appendScalar(latestPayload(), 'own');
    const api = apiWith(vi.fn(async () => jsonResponse(payload)));
    expect((await api.latest('gfs')).publication?.surfaces.find(surface => surface.kind === 'native')?.layers).toContain('visibility-m');
    const fine = payload.manifest.surfaces.find(surface => surface.kind === 'fine')!;
    fine.samples.channelCount = 999999;
    await expect(api.latest('gfs')).rejects.toBeInstanceOf(InvalidApiResponseError);
    fine.samples.channelCount = payload.manifest.frames.length * fine.layers.length;
    fine.samples.shards[0]!.bytes = -1;
    await expect(api.latest('gfs')).rejects.toBeInstanceOf(InvalidApiResponseError);
    fine.samples.shards[0]!.bytes = fine.samples.storedCells * fine.samples.channelCount * 5;
    const native = payload.manifest.surfaces.find(surface => surface.kind === 'native')!;
    native.samples.channelCount = 1;
    await expect(api.latest('gfs')).rejects.toBeInstanceOf(InvalidApiResponseError);
    native.samples.channelCount = payload.manifest.frames.length * native.layers.length;
    native.samples.shards[0]!.bytes = -1;
    await expect(api.latest('gfs')).rejects.toBeInstanceOf(InvalidApiResponseError);
  });

  it('rejects an extra descriptor or method that does not match its key', async () => {
    const cases = [
      (manifest: ExtendedManifest) => { manifest.descriptors.layers['visibility-m']!.id = 'visibility-km'; },
      (manifest: ExtendedManifest) => { manifest.descriptors.methods['native-middle-cloud-v1']!.outputs = []; },
      (manifest: ExtendedManifest) => { manifest.descriptors.methods['native-middle-cloud-v1']!.id = 'other-method'; },
      (manifest: ExtendedManifest) => { manifest.descriptors.methods['native-middle-cloud-v1'] = { outputs: ['visibility-m'] }; },
      (manifest: ExtendedManifest) => { manifest.descriptors.methods['native-middle-cloud-v1']!.outputs = ['precip-rate']; },
      (manifest: ExtendedManifest) => { manifest.method.id = `${manifest.method.id}+not-published`; }
    ];
    const shared = appendScalar(latestPayload(), 'shared');
    shared.manifest.method.id = `${shared.manifest.method.id}+bogus`;
    await expect(apiWith(vi.fn(async () => jsonResponse(shared))).latest('gfs')).rejects.toBeInstanceOf(InvalidApiResponseError);
    for (const mutate of cases) {
      const payload = appendScalar(latestPayload(), 'own');
      mutate(payload.manifest);
      await expect(apiWith(vi.fn(async () => jsonResponse(payload))).latest('gfs')).rejects.toBeInstanceOf(InvalidApiResponseError);
    }
  });

  it('rejects a sample whose extra-field layout differs from the pinned publication', async () => {
    const payload = appendScalar(latestPayload(), 'shared');
    let body = extendedSample(payload.manifest, ['precip-rate']);
    const api = apiWith(latestOr(payload, () => body)), build = await api.latest('gfs');
    const native = () => body.surfaces.find(surface => surface.kind === 'native')!;
    const fine = () => body.surfaces.find(surface => surface.kind === 'fine')!;
    native().layers.push('totally-unpublished-field');
    await expect(api.sample(build, request)).rejects.toThrow(/surfaces/);
    body = extendedSample(payload.manifest, ['precip-rate']);
    native().layers = native().layers.filter(id => id !== 'visibility-m');
    fine().layers.push('visibility-m');
    await expect(api.sample(build, request)).rejects.toThrow(/surfaces/);
    body = extendedSample(payload.manifest, ['precip-rate']);
    native().layers = native().layers.filter(id => id !== 'visibility-m');
    await expect(api.sample(build, request)).rejects.toThrow(/surfaces/);
    body = extendedSample(payload.manifest, ['precip-rate']);
    native().layers.push('visibility-m');
    await expect(api.sample(build, request)).rejects.toThrow(/surfaces/);
  });

  it('reports a malformed catalog or batch container without retrying', async () => {
    const catalogFetch = vi.fn<typeof fetch>(async () => jsonResponse({ models: [{ model: 'gfs', available: true, surfaces: { layers: ['precip-rate'] } }] }));
    await expect(apiWith(catalogFetch, { retryDelayMs: 0 }).catalog()).rejects.toBeInstanceOf(InvalidApiResponseError);
    expect(catalogFetch).toHaveBeenCalledTimes(1);
    const payload = appendScalar(latestPayload(), 'shared');
    const batchFetch = latestOr(payload, () => ({ points: [null] })), api = apiWith(batchFetch, { retryDelayMs: 0 });
    const build = await api.latest('gfs');
    await expect(api.samples(build, { points: [{ lat: 0.5, lon: 0.5 }], frames: ['h001'], layers: ['precip-rate'] })).rejects.toBeInstanceOf(InvalidApiResponseError);
    expect(batchFetch).toHaveBeenCalledTimes(2);
  });

  it('keeps the whole forecast of a build with no raster artifacts and no templates', async () => {
    const free = rasterFreeManifest(), { templates: _templates, ...latest } = fixtureLatest(free);
    const stored = JSON.parse(JSON.stringify(free)) as unknown;
    const fetchImpl = vi.fn<typeof fetch>(async input => jsonResponse(String(input).includes('/latest') ? latest : stored));
    const api = new ApiClient({ baseUrl: 'https://api.test', fetchImpl, now: () => Date.parse(free.createdAt) });
    for (const build of [await api.latest('gfs'), await api.run('gfs', free.buildId)]) {
      expect(build.manifest.artifacts).toEqual([]);
      expect(build.templates).toEqual({});
      expect(build.manifest.layers).toEqual(free.layers);
      expect(build.manifest.mapData).toEqual(free.mapData);
      expect(build.manifest.frames).toHaveLength(free.frames.length);
    }
  });

  it('requires every rendered layer template', async () => {
    const payload = nativeLatestPayload(); delete payload.templates!['usable-lift-agl'];
    const { client: api } = client(() => payload);
    await expect(api.latest('gfs')).rejects.toBeInstanceOf(InvalidApiResponseError);
  });

  it('pins native precipitation and fine lift in frame-group-block-shards-v1', async () => {
    const payload = latestPayload();
    const { client: api, fetchImpl } = client(() => payload);
    const build = await api.latest('gfs');
    expect(fetchImpl).toHaveBeenCalledWith('https://api.test/v1/models/gfs/latest?expand=manifest', expect.anything());
    expect(build.manifest.surfaces.every(surface => surface.samples.format === 'frame-group-block-shards-v1')).toBe(true);
    expect(build.templates['usable-lift-agl']).toContain('/usable-lift-agl/');
    expect(build.templates).not.toHaveProperty('precip-rate');
    expect(build.expiresAtMs).toBe(Date.parse(expiresAt));
  });

  it('accepts a matching v5 sample and preserves surface ownership', async () => {
    const { fetchImpl, client: api } = client();
    fetchImpl.mockResolvedValueOnce(jsonResponse(samplePayload()));
    const build = await api.latest('gfs');
    const result = await api.sample(build, { lat: 0.5, lon: 0.5, frames: ['h001'], layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate'] });
    expect(result.frames[0]!.layers['usable-lift-msl']).toMatchObject({ surfaceId: 'fine', value: 310 });
    expect(result.frames[0]!.layers['precip-rate']).toMatchObject({ surfaceId: 'native', value: 7 });
  });

  it('rejects a sample whose declared surfaces differ from the pinned build', async () => {
    const payload = samplePayload();
    if (payload.version !== 5) throw new Error('Expected a v5 sample payload');
    payload.surfaces[0]!.coverage.maxZoom = 1;
    const { fetchImpl, client: api } = client();
    fetchImpl.mockResolvedValueOnce(jsonResponse(payload));
    const build = await api.latest('gfs');
    await expect(api.sample(build, { lat: 0.5, lon: 0.5 })).rejects.toBeInstanceOf(InvalidApiResponseError);
  });

  it('rejects a sample using the native lift method instead of the pinned terrain-column method', async () => {
    const payload = samplePayload();
    payload.method.id = `${LIFT_METHOD.id}+${descriptors.layers['precip-rate'].methodId}`;
    const { fetchImpl, client: api } = client();
    fetchImpl.mockResolvedValueOnce(jsonResponse(payload));
    const build = await api.latest('gfs');
    await expect(api.sample(build, { lat: 0.5, lon: 0.5 })).rejects.toBeInstanceOf(InvalidApiResponseError);
  });

  it('rejects a legacy expanded manifest at the cutover boundary', async () => {
    const payload = latestPayload();
    const { client: api } = client(() => ({ ...payload, manifest: { ...manifest, version: 3 } }));
    await expect(api.latest('gfs')).rejects.toBeInstanceOf(InvalidApiResponseError);
  });

  it('rechecks the pinned v5 expiry after an in-flight sample', async () => {
    let now = Date.parse(created);
    let resolveResponse!: (response: Response) => void;
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(latestPayload()))
      .mockImplementationOnce(() => new Promise(resolve => { resolveResponse = resolve; }));
    const api = new ApiClient({ baseUrl: 'https://api.test', fetchImpl, now: () => now });
    const build = await api.latest('gfs');
    const pending = api.sample(build, { lat: 0.5, lon: 0.5 });
    now = Date.parse(expiresAt);
    resolveResponse(jsonResponse(samplePayload()));
    await expect(pending).rejects.toBeInstanceOf(ExpiredBuildError);
  });
});

describe('ApiClient multi-point samples', () => {
  const points = [{ lat: 0.123456789, lon: 0.456789123 }, { lat: 0.5, lon: 0.5 }];
  function batch() {
    return { version: 1, model: 'gfs', buildId, expiresAt, points: points.map((point, index) => ({ index, sample: { ...samplePayload(), ...point } })) };
  }
  it('pins all point responses and preserves full coordinates and request order', async () => {
    const { fetchImpl, client: api } = client(); fetchImpl.mockResolvedValueOnce(jsonResponse(batch()));
    const build = await api.latest('gfs'), payload = await api.samples(build, { points });
    const url = new URL(String(fetchImpl.mock.calls[1][0]));
    expect(url.pathname).toBe(`/v1/models/gfs/runs/${buildId}/samples`);
    expect(url.searchParams.get('points')).toBe('0.123456789,0.456789123;0.5,0.5');
    expect(payload.points.map(({ sample }) => ({ lat: sample.lat, lon: sample.lon }))).toEqual(points);
  });
  it.each([
    ['wrong order', (payload: ReturnType<typeof batch>) => { payload.points.reverse(); }],
    ['wrong coordinate', (payload: ReturnType<typeof batch>) => { payload.points[0].sample.lat = 0; }],
    ['missing point', (payload: ReturnType<typeof batch>) => { payload.points.pop(); }],
    ['wrong source', (payload: ReturnType<typeof batch>) => { payload.points[0].sample.source.provenanceSha256 = hash('b'); }],
    ['wrong frame', (payload: ReturnType<typeof batch>) => { payload.points[0].sample.frames[0].intervalStart = created; }],
    ['wrong value', (payload: ReturnType<typeof batch>) => { payload.points[0].sample.frames[0].layers['precip-rate'].value = null; }],
  ] as const)('rejects %s through the same pinned sample validation', async (_name, edit) => {
    const body = batch(); edit(body);
    const { fetchImpl, client: api } = client(); fetchImpl.mockResolvedValueOnce(jsonResponse(body));
    await expect(api.samples(await api.latest('gfs'), { points })).rejects.toBeInstanceOf(InvalidApiResponseError);
  });
  it('accepts an echo the API rounded to three decimals and rejects one farther off', async () => {
    const rounded = batch(); Object.assign(rounded.points[0].sample, { lat: 0.123, lon: 0.457 });
    Object.assign(rounded.points[1].sample, { lat: 0.5005, lon: 0.4995 });
    const { fetchImpl, client: api } = client(), build = await api.latest('gfs');
    fetchImpl.mockResolvedValueOnce(jsonResponse(rounded));
    await expect(api.samples(build, { points })).resolves.toMatchObject({ points: [{ index: 0 }, { index: 1 }] });
    for (const edit of [{ lat: 0.5006 }, { lon: 0.4994 }]) {
      const far = batch(); Object.assign(far.points[1].sample, edit);
      fetchImpl.mockResolvedValueOnce(jsonResponse(far));
      await expect(api.samples(build, { points })).rejects.toBeInstanceOf(InvalidApiResponseError);
    }
  });
  it('checks aggregate value, point and coordinate limits before fetching', async () => {
    const { fetchImpl, client: api } = client(), build = await api.latest('gfs');
    await expect(api.samples(build, { points: [] })).rejects.toBeInstanceOf(RangeError);
    await expect(api.samples(build, { points: Array(65).fill(points[0]) })).rejects.toBeInstanceOf(RangeError);
    await expect(api.samples(build, { points: [{ lat: NaN, lon: 0 }] })).rejects.toBeInstanceOf(RangeError);
    build.manifest.descriptors.maxSampleValues = 5;
    await expect(api.samples(build, { points })).rejects.toBeInstanceOf(RangeError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

});

describe('ApiClient native profiles', () => {
  it('accepts a profile echoed at the rounded point', async () => {
    const { fetchImpl, client: api } = client(() => profileLatestPayload()), build = await api.latest('gfs');
    fetchImpl.mockResolvedValueOnce(jsonResponse(profilePayload()));
    await expect(api.profile(build, { lat: 0.5004, lon: 0.4996 })).resolves.toMatchObject({ buildId });
    fetchImpl.mockResolvedValueOnce(jsonResponse(profilePayload()));
    await expect(api.profile(build, { lat: 0.5006, lon: 0.5 })).rejects.toBeInstanceOf(InvalidApiResponseError);
  });
  it('admits profile scalars independently of the scalar-sample value limit', async () => {
    const payload = profileLatestPayload(); payload.manifest!.descriptors.maxSampleValues = 1;
    const { fetchImpl, client: api } = client(() => payload); fetchImpl.mockResolvedValueOnce(jsonResponse(profilePayload()));
    await expect(api.profile(await api.latest('gfs'), { lat: 0.5, lon: 0.5 })).resolves.toMatchObject({ buildId });
    expect(estimateProfileResponseBytes(24, 30, 30)).toBeLessThan(MAX_POINT_RESPONSE_BYTES);
    expect(new TextEncoder().encode(JSON.stringify(profilePayload())).length).toBeLessThan(estimateProfileResponseBytes(1, 3, 2));
  });

  it('rejects oversized profile JSON selections before fetching data', async () => {
    const payload = profileLatestPayload(30, 256);
    const { fetchImpl, client: api } = client(() => payload);
    await expect(api.profile(await api.latest('gfs'), { lat: 0.5, lon: 0.5, frames: 'all' })).rejects.toThrow('Selected profile response exceeds byte budget');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('defaults extended v5 point products to one frame and checks explicit all selections', async () => {
    const latest = profileLatestPayload(144, 30), pinned = latest.manifest!;
    if (pinned.version !== 5) throw new Error('Expected a v5 fixture');
    const sample = samplePayload();
    if (sample.version !== 5) throw new Error('Expected a v5 sample');
    sample.method = pinned.method;
    sample.surfaces = pinned.surfaces.map(({ id, kind, layers, coverage }) => ({ id, kind, layers, coverage }));
    sample.frames[0]!.layers['thermal-velocity'] = profilePayload().frames[0]!.layers['thermal-velocity']!;
    const points = [{ lat: 0.5, lon: 0.5 }, { lat: 0.25, lon: 0.75 }];
    const batch = { version: 1, model: 'gfs', buildId, expiresAt,
      points: points.map((point, index) => ({ index, sample: { ...sample, ...point } })) };
    const { fetchImpl, client: api } = client(() => latest), build = await api.latest('gfs');
    fetchImpl.mockResolvedValueOnce(jsonResponse(sample)).mockResolvedValueOnce(jsonResponse(batch)).mockResolvedValueOnce(jsonResponse(profilePayload()));
    expect((await api.sample(build, points[0]!)).frames.map(frame => frame.id)).toEqual(['h001']);
    expect((await api.samples(build, { points })).points).toHaveLength(2);
    expect((await api.profile(build, points[0]!)).frames.map(frame => frame.id)).toEqual(['h001']);
    for (const [url] of fetchImpl.mock.calls.slice(1)) expect(new URL(String(url)).searchParams.get('frame')).toBe('h001');
    await expect(api.sample(build, { ...points[0]!, frames: 'all' })).rejects.toThrow('point/frame/layer');
    await expect(api.samples(build, { points, frames: 'all' })).rejects.toThrow('point/frame/layer');
    await expect(api.profile(build, { ...points[0]!, frames: 'all' })).rejects.toThrow('Selected profile response exceeds byte budget');
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('loads all native fields while preserving native model ground and missing profile values', async () => {
    const { fetchImpl, client: api } = client(profileLatestPayload); fetchImpl.mockResolvedValueOnce(jsonResponse(profilePayload()));
    const build = await api.latest('gfs'), payload = await api.profile(build, { lat: 0.5, lon: 0.5 });
    const url = new URL(String(fetchImpl.mock.calls[1][0]));
    expect(url.searchParams.get('layers')).toBe('precip-rate,thermal-velocity');
    expect(payload.frames[0].profile.modelTerrainM).toBe(100);
    expect(payload.frames[0].profile.levels[1].dewPointC).toBeNull();
    expect(payload.cell).toMatchObject({ index: 2, lat: 0, lon: 0, surfaceId: 'native' });
  });
  it('retains nullable interior rows and known measurements when model ground is unavailable', async () => {
    for (const missingGround of [false, true]) {
      const body = profilePayload(), profile = body.frames[0].profile;
      profile.levels.splice(1, 0, { pressureHpa: null, heightM: null, temperatureC: null,
        dewPointC: 5, uWindMps: 7, vWindMps: 8, omegaPaS: null });
      if (missingGround) { profile.modelTerrainM = null; profile.status = 'unavailable'; }
      const { fetchImpl, client: api } = client(profileLatestPayload); fetchImpl.mockResolvedValueOnce(jsonResponse(body));
      const result = await api.profile(await api.latest('gfs'), { lat: 0.5, lon: 0.5 });
      expect(result.frames[0].profile.levels).toHaveLength(3);
      expect(result.frames[0].profile.levels[1]).toMatchObject({ heightM: null, temperatureC: null, uWindMps: 7 });
      expect(result.frames[0].profile.modelTerrainM).toBe(missingGround ? null : 100);
    }
  });
  it.each([
    ['wrong build', (payload: ProfileResponse) => { payload.buildId = 'other'; }],
    ['wrong cycle', (payload: ProfileResponse) => { payload.cycle = expiresAt; }],
    ['wrong generation time', (payload: ProfileResponse) => { payload.createdAt = expiresAt; }],
    ['wrong coordinate', (payload: ProfileResponse) => { payload.lat = 0; }],
    ['wrong source', (payload: ProfileResponse) => { payload.source.provenanceSha256 = hash('b'); }],
    ['wrong cell index', (payload: ProfileResponse) => { payload.cell!.index = 4; }],
    ['wrong cell coordinate', (payload: ProfileResponse) => { payload.cell!.lon = 0.1; }],
    ['wrong cell surface', (payload: ProfileResponse) => { payload.cell!.surfaceId = 'fine'; }],
    ['wrong frame selection', (payload: ProfileResponse) => { payload.frames[0].id = 'other'; }],
    ['wrong native ownership', (payload: ProfileResponse) => { payload.frames[0].layers['thermal-velocity'].surfaceId = 'fine'; }],
    ['invalid flags', (payload: ProfileResponse) => { payload.frames[0].layers['thermal-velocity'].support = 256; }],
    ['interpolated values', (payload: ProfileResponse) => { payload.frames[0].layers['thermal-velocity'].interpolated = true; }],
    ['inconsistent coverage', (payload: ProfileResponse) => { payload.cell = null; }],
    ['invalid scalar missingness', (payload: ProfileResponse) => { payload.frames[0].layers['precip-rate'].value = null; }],
    ['invalid vertical order', (payload: ProfileResponse) => { payload.frames[0].profile.levels.reverse(); }],
    ['invalid known height across a gap', (payload: ProfileResponse) => {
      const levels = payload.frames[0].profile.levels;
      levels.splice(1, 0, { ...levels[0], pressureHpa: null, heightM: null, temperatureC: null });
      levels[2].heightM = 150;
    }],
    ['invalid known pressure across a gap', (payload: ProfileResponse) => {
      const levels = payload.frames[0].profile.levels;
      levels.splice(1, 0, { ...levels[0], pressureHpa: null, heightM: null, temperatureC: null });
      levels[2].pressureHpa = 980;
    }],
  ] as const)('rejects %s', async (_name, edit) => {
    const body = profilePayload(); edit(body);
    const { fetchImpl, client: api } = client(profileLatestPayload); fetchImpl.mockResolvedValueOnce(jsonResponse(body));
    await expect(api.profile(await api.latest('gfs'), { lat: 0.5, lon: 0.5 })).rejects.toBeInstanceOf(InvalidApiResponseError);
  });
  it('validates a selected subset and refuses fine fields or unsupported profiles before a request', async () => {
    const body = profilePayload(); delete body.frames[0].layers['precip-rate'];
    const { fetchImpl, client: api } = client(profileLatestPayload); fetchImpl.mockResolvedValueOnce(jsonResponse(body));
    const build = await api.latest('gfs');
    await expect(api.profile(build, { lat: 0.5, lon: 0.5, frames: ['h001'], layers: ['thermal-velocity'] })).resolves.toMatchObject({ buildId });
    await expect(api.profile(build, { lat: 0.5, lon: 0.5, layers: ['usable-lift-msl'] })).rejects.toBeInstanceOf(RangeError);
    await expect(api.profile({ ...build, manifest }, { lat: 0.5, lon: 0.5 })).rejects.toBeInstanceOf(RangeError);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it('applies the same expiry and cancellation lifecycle to new point routes', async () => {
    let now = Date.parse(created);
    let finish!: (response: Response) => void;
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse(profileLatestPayload())).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const api = new ApiClient({ baseUrl: 'https://api.test', fetchImpl, now: () => now });
    const build = await api.latest('gfs');
    const pending = api.profile(build, { lat: 0.5, lon: 0.5 });
    now = Date.parse(expiresAt); finish(jsonResponse(profilePayload()));
    await expect(pending).rejects.toBeInstanceOf(ExpiredBuildError);
    const controller = new AbortController(); controller.abort(new Error('superseded'));
    await expect(api.samples(build, { points: [{ lat: 0, lon: 0 }], signal: controller.signal, now: Date.parse(created) })).rejects.toThrow('superseded');
  });
});
