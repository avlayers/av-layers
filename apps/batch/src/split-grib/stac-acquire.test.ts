import { expect, it, vi } from 'vitest';
import { getProduct } from '@av/contracts/models';
import { createNormalizedFrameTarget } from '../provider.js';
import { createSplitGribAcquisitionSession, splitGribCachePath } from './acquire.js';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { admitSplitGribRun, discoverSplitGribRun } from './discover.js';
import { splitGribFieldUrl } from './fields.js';
import { splitSource, type SplitSource } from './source.js';
import { createStacResolver, readUniformMessages, stacCycleMissing } from './stac.js';
import { readdir, readFile } from 'node:fs/promises';
import { decodeSplitGribField, fixedSurfaceValue } from './grib.js';
import { gribMessage, gribSection, gribSurface, signed16, type GribField } from '~tests/sources-grib.js';
import { useTempDirs } from '~tests/temp-dirs.js';
import { onFakeClock } from '~tests/fakeable-delay.js';

vi.mock('node:timers/promises', async original => ({ ...await original(), setTimeout: (await import('~tests/fakeable-delay.js')).fakeableSetTimeout }));

// A four-cell MeteoSwiss-shaped source: STAC-resolved signed URLs, multi-level objects of three full levels (four half
// levels), ensemble control templates 4.1/4.11, and constants stamped with another cycle.
const cycle = '2026-11-13T06:00:00.000Z';
const product = getProduct('icon-eu')!;
const configured = splitSource(product);
const UUID = '17643da2574959b644d254a3cd6e2bc0';
const stac = {
  endpoint: 'https://stac.test/api/stac/v1', collection: 'ch.test.icon', objectBaseUrl: 'https://objects.test/nwp/',
  staticBaseUrl: 'https://objects.test/static/', objectPrefix: 'icon-test', horizontalConstants: 'horizontal.grib2',
  verticalConstants: 'vertical.grib2', levelCount: 3
};
const { urlTemplate: _url, discoveryLagHours, ...dwd } = configured.upstream;
const source = splitSource({ ...product,
  grid: { kind: 'regular-latlon', width: 2, height: 2, lat0: 50, lon0: 10, dx: 0.0625, dy: -0.0625, earthRadiusM: 6371229, wrapLongitude: false },
  capabilities: { ...product.capabilities, maxVerticalLevels: 1 },
  upstream: { ...dwd, discoveryLagHours, provider: 'MeteoSwiss', centre: 215, stac, modelLevels: [2],
    nativeGrid: { ...configured.upstream.nativeGrid!, number: 1, uuid: UUID, pointCount: 4 },
    auxSurface: { u10mMps: configured.upstream.auxSurface!.u10mMps!, v10mMps: configured.upstream.auxSurface!.v10mMps! },
    auxLevels: { uWindMps: configured.upstream.auxLevels!.uWindMps!, vWindMps: configured.upstream.auxLevels!.vWindMps!, omegaPaS: configured.upstream.auxLevels!.omegaPaS! } }
});
const activeIndices = Uint32Array.of(0, 1, 2, 3);
const temp = useTempDirs(), cacheDirectory = () => temp.dir('stac-acquire-');

type Request = { field: string; hour: number; level: number | null };

function values({ field, hour, level }: Request): readonly number[] {
  if (field === 'CLAT') return [49.9375, 50, 49.9375, 50];
  if (field === 'CLON') return [10.0625, 10, 10, 10.0625];
  const offset = { HSURF: 100, HHL: level === 3 ? 100 : 120, T_2M: 280, QV_2M: 1 / 256, QV: 1 / 256,
    PS: 100000, T: 270 + (level ?? 0), P: 99000, U: -2, V: 4, U_10M: -2, V_10M: 4, W: level === 3 ? 3 : 1 }[field];
  return Array.from({ length: 4 }, (_, cell) => {
    if (field === 'ASHFL_S') return -10 * (hour - 1) - cell;
    if (field === 'ALHFL_S') return -10 * (hour + 1) - cell;
    if (field === 'TOT_PREC') return hour * (cell + 1);
    if (offset === undefined) throw new Error(`Unexpected fixture field ${field}`);
    return offset + (field === 'QV_2M' || field === 'QV' ? 0 : field === 'V' || field === 'V_10M' ? -cell : field === 'HSURF' || field === 'HHL' ? 10 * cell : cell);
  });
}

/** One message in MeteoSwiss's encoding: centre 215, generating process 4, control member of an 11-member ensemble. */
function fieldBytes(spec: SplitSource['specs'][string], selected: Request, data: readonly number[], options: { perturbation?: number; stampHour?: number; firstSurfaceScale?: number } = {}): Buffer {
  const statistical = spec.templateNumber === 8, e = 3, reference = Math.min(...data);
  const scale = selected.field === 'CLAT' || selected.field === 'CLON' ? -4 : 0;
  const s3 = gribSection(3, 35, [[6, 4, 4], [12, 2, 101], [14, 1, 6], [17, 1, 1], [18, 1, 1]]);
  s3.bytes.set(Buffer.from(UUID, 'hex'), 19);
  const level = spec.kind === 'model-level' || spec.kind === 'half-level' || spec.field === 'HHL' ? selected.level! : spec.firstFixedSurfaceValue ?? 0;
  const surfaceScale = options.firstSurfaceScale ?? 0;
  const s4 = gribSection(4, statistical ? 61 : 37, [[7, 2, statistical ? 11 : 1], [9, 1, spec.parameterCategory], [10, 1, spec.parameterNumber], [11, 1, 4], [17, 1, 1],
    [18, 4, statistical ? 0 : selected.hour], [22, 1, spec.firstFixedSurfaceType], [23, 1, surfaceScale], [24, 4, level * 10 ** surfaceScale],
    ...gribSurface(28, spec.secondFixedSurfaceType, spec.secondFixedSurfaceType === 255 ? null
      : spec.kind === 'model-level' ? selected.level! + 1 : spec.secondFixedSurfaceValue ?? 0),
    [34, 1, 192], [35, 1, options.perturbation ?? 0], [36, 1, 11],
    ...(statistical ? [[34 + e, 2, 2026], [36 + e, 1, 11], [37 + e, 1, 13], [38 + e, 1, 6 + selected.hour], [41 + e, 1, 1], [46 + e, 1, spec.statisticalProcessCode!],
      [47 + e, 1, 2], [48 + e, 1, 1], [49 + e, 4, selected.hour], [53 + e, 1, 255]] as GribField[] : [])]);
  const s5 = gribSection(5, 21, [[5, 4, data.length], [15, 2, signed16(scale)], [19, 1, 8]]);
  s5.view.setFloat32(11, reference);
  const s7 = gribSection(7, 5 + data.length);
  data.forEach((value, index) => { s7.bytes[5 + index] = (value - reference) / 2 ** scale; });
  return Buffer.from(gribMessage([gribSection(1, 21, [[5, 2, 215], [12, 2, 2026], [14, 1, 11], [15, 1, 13], [16, 1, options.stampHour ?? 6]]),
    s3, s4, s5, gribSection(6, 6, [[5, 1, 255]]), s7]));
}

function objectBytes(path: string, change?: (selected: Request, bytes: Buffer) => Buffer): Buffer {
  const message = (selected: Request) => {
    const bytes = fieldBytes(source.specs[selected.field]!, selected, values(selected), { stampHour: selected.hour === 0 && /static/.test(path) ? 9 : 6 });
    return change ? change(selected, bytes) : bytes;
  };
  if (path === '/static/horizontal.grib2') return Buffer.concat(['FR_LAND', 'CLAT', 'HSURF', 'CLON'].filter(field => source.specs[field])
    .map(field => message({ field, hour: 0, level: null })));
  if (path === '/static/vertical.grib2') return Buffer.concat([1, 2, 3, 4].map(level => message({ field: 'HHL', hour: 0, level })));
  const match = /^\/nwp\/icon-test-202611130600-(\d+)-([a-z0-9_]+)-ctrl\.grib2$/.exec(path);
  if (!match) throw new Error(`Unexpected object ${path}`);
  const field = match[2]!.toUpperCase(), hour = Number(match[1]), kind = source.specs[field]!.kind;
  const levels = kind === 'model-level' ? [1, 2, 3] : kind === 'half-level' ? [1, 2, 3, 4] : [null];
  return Buffer.concat(levels.map(level => message({ field, hour, level })));
}

const horizon = (hour: number) => `P${Math.floor(hour / 24)}DT${String(hour % 24).padStart(2, '0')}H00M00S`;

function transport(options: { change?: (selected: Request, bytes: Buffer) => Buffer; missing?: (field: string, hour: number) => boolean } = {}) {
  return vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.href === `${stac.endpoint}/search`) {
      const body = JSON.parse(String(init!.body)) as Record<string, unknown>, field = String(body['forecast:variable']);
      const hours = source.model.forecast.hours.filter(hour => !options.missing?.(field, hour));
      // Two pages: the cursor carries the second half.
      const half = Math.ceil(hours.length / 2), second = body.cursor === 'next';
      const features = (second ? hours.slice(half) : hours.slice(0, half)).map(hour => ({
        properties: { 'forecast:reference_datetime': '2026-11-13T06:00:00Z', 'forecast:horizon': horizon(hour), 'forecast:variable': field, 'forecast:perturbed': false },
        assets: { a: { href: `https://objects.test/nwp/icon-test-202611130600-${hour}-${field.toLowerCase()}-ctrl.grib2?Signature=x` } } }));
      return Response.json({ features, links: second ? [] : [{ rel: 'next', body: { cursor: 'next' } }] });
    }
    if (url.href === `${stac.endpoint}/collections/${stac.collection}/assets`) {
      return Response.json({ assets: ['horizontal.grib2', 'vertical.grib2'].map(id => ({ id, href: `https://objects.test/static/${id}?Signature=x` })) });
    }
    if (url.searchParams.get('Signature') !== 'x') return new Response(null, { status: 404 });
    const bytes = objectBytes(url.pathname, options.change);
    const range = /^bytes=(\d+)-(\d*)$/.exec(new Headers(init?.headers).get('range') ?? '');
    if (!range) return new Response(new Uint8Array(bytes));
    const start = Number(range[1]), end = range[2] ? Number(range[2]) : bytes.length - 1;
    return new Response(new Uint8Array(bytes.subarray(start, end + 1)), { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${bytes.length}` } });
  });
}

it('keys MeteoSwiss objects on stable paths, one message per level', () => {
  expect(splitGribFieldUrl(source, 'T', cycle, { hour: 3, level: 2 })).toBe('https://objects.test/nwp/icon-test-202611130600-3-t-ctrl.grib2#L2');
  expect(splitGribFieldUrl(source, 'T_2M', cycle, { hour: 3 })).toBe('https://objects.test/nwp/icon-test-202611130600-3-t_2m-ctrl.grib2');
  expect(splitGribFieldUrl(source, 'HHL', cycle, { level: 3 })).toBe('https://objects.test/static/vertical.grib2#HHL/L3');
  expect(splitGribFieldUrl(source, 'CLAT', cycle)).toBe('https://objects.test/static/horizontal.grib2#CLAT');
});

it('reads each object once, keeps the selected levels, and replays the cache offline', async () => {
  const cacheDir = await cacheDirectory(), fetchImpl = transport();
  const session = await createSplitGribAcquisitionSession(source, { cycle, activeIndices, cacheDir, fetchImpl });
  try {
    const frame = await session.acquire(3, createNormalizedFrameTarget(4, 1, true, true));
    expect([...frame.terrainM]).toEqual([110, 130, 120, 100]); expect([...frame.hgtM[0]!]).toEqual([120, 140, 130, 110]);
    expect([...frame.tempK[0]!]).toEqual([273, 275, 274, 272]);
    expect([...frame.sensibleHeatFluxWm2]).toEqual([41, 43, 42, 40]); expect([...frame.precipitationMmPerHour!]).toEqual([2, 4, 3, 1]);
    expect(frame.receipt.objects).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'T', level: 2, url: 'https://objects.test/nwp/icon-test-202611130600-3-t-ctrl.grib2#L2', cacheHit: false }),
      expect.objectContaining({ field: 'HHL', level: 3, url: 'https://objects.test/static/vertical.grib2#HHL/L3' })]));
    const reads = fetchImpl.mock.calls.map(([url, init]) => `${new URL(String(url)).pathname} ${new Headers(init?.headers).get('range') ?? ''}`);
    // T holds three 1-level messages; level 2 alone is read after the 16-byte header.
    const t = reads.filter(read => read.includes('-3-t-ctrl'));
    expect(t).toHaveLength(2); expect(t[0]).toMatch(/bytes=0-15$/);
    expect(reads.filter(read => read.startsWith('/static/'))).toHaveLength(2);
    // Each variable is searched once (two pages) and serves both frames.
    await session.acquire(4);
    const searches = fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('/search')).map(([, init]) => JSON.parse(String(init!.body))['forecast:variable']);
    expect(searches.filter(field => field === 'T')).toHaveLength(2);
  } finally { await session.close(); }
  const offlineFetch = vi.fn<typeof fetch>();
  const offline = temp.closeLater(await createSplitGribAcquisitionSession(source, { cycle, activeIndices, cacheDir, fetchImpl: offlineFetch, offline: true }));
  expect([...(await offline.acquire(3)).tempK[0]!]).toEqual([273, 275, 274, 272]);
  expect(offlineFetch).not.toHaveBeenCalled();
});

it('stages every constant on one cell so shards read them from the cache', async () => {
  const cacheDir = await cacheDirectory(), fetchImpl = transport();
  const planner = await createSplitGribAcquisitionSession(source, { cycle, activeIndices: Uint32Array.of(0), cacheDir, fetchImpl });
  try { expect((await planner.cacheStatics()).map(receipt => receipt.field).sort()).toEqual(['CLAT', 'CLON', 'HHL', 'HHL', 'HSURF']); }
  finally { await planner.close(); }
  fetchImpl.mockClear();
  const shard = temp.closeLater(await createSplitGribAcquisitionSession(source, { cycle, activeIndices, cacheDir, fetchImpl }));
  await shard.acquire(3);
  expect(fetchImpl.mock.calls.some(([url]) => String(url).includes('/static/') || String(url).endsWith('/assets'))).toBe(false);
});

it.each([
  { failure: 'a perturbed member', change: (selected: Request, bytes: Buffer) => selected.field === 'T' ? fieldBytes(source.specs.T!, selected, values(selected), { perturbation: 3 }) : bytes, error: /not the control member/ },
  { failure: 'unequal messages', change: (selected: Request, bytes: Buffer) => selected.field === 'P' && selected.level === 3 ? Buffer.concat([bytes.subarray(0, 8), Buffer.from([0, 0, 0, 0, 0, 0, 0, bytes.length + 1]), bytes.subarray(16), Buffer.from('7')]) : bytes, error: /is [0-9]+ B, not 3 messages/ },
  { failure: 'a weather field from another cycle', change: (selected: Request, bytes: Buffer) => selected.field === 'PS' ? fieldBytes(source.specs.PS!, selected, values(selected), { stampHour: 9 }) : bytes, error: /reference time mismatch/ }
])('rejects $failure', async ({ change, error }) => {
  const session = temp.closeLater(await createSplitGribAcquisitionSession(source, { cycle, activeIndices, cacheDir: await cacheDirectory(), fetchImpl: transport({ change }) }));
  await expect(session.acquire(3)).rejects.toThrow(error);
});

it('rejects a search item whose object is not the requested field and step', async () => {
  const fetchImpl = transport();
  const wrong = vi.fn<typeof fetch>(async (input, init) => {
    const response = await fetchImpl(input, init);
    if (!String(input).endsWith('/search')) return response;
    const body = await response.json() as { features: { assets: { a: { href: string } } }[] };
    for (const feature of body.features) feature.assets.a.href = feature.assets.a.href.replace('-ctrl', '-pert');
    return Response.json(body);
  });
  await expect(stacCycleMissing(source, cycle, { fetchImpl: wrong })).rejects.toThrow(/has no asset at/);
});

it('fails a constants file that lacks a needed half level, then reads it again once corrected', async () => {
  let broken = true;
  const fetchImpl = transport({ change: (selected, bytes) => broken && selected.field === 'HHL' && selected.level === 3 ? fieldBytes(source.specs.HHL!, { ...selected, level: 9 }, values(selected)) : bytes });
  const session = temp.closeLater(await createSplitGribAcquisitionSession(source, { cycle, activeIndices, cacheDir: await cacheDirectory(), fetchImpl }));
  await expect(session.acquire(3)).rejects.toThrow(/constants lack .*vertical\.grib2#HHL\/L3/);
  broken = false;
  expect([...(await session.acquire(3)).hgtM[0]!]).toEqual([120, 140, 130, 110]);
});

it('fails admission at once on a permanent STAC error and waits through transport failures', async () => {
  const fetchImpl = transport();
  const gone = vi.fn<typeof fetch>(async (input, init) => String(input).endsWith('/search') ? new Response(null, { status: 403 }) : fetchImpl(input, init));
  await expect(admitSplitGribRun(source, cycle, { fetchImpl: gone })).rejects.toThrow(/HTTP 403/);
  let failures = 1;
  const flaky = vi.fn<typeof fetch>(async (input, init) => String(input).endsWith('/search') && failures-- > 0 ? new Response(null, { status: 503 }) : fetchImpl(input, init));
  expect(await stacCycleMissing(source, cycle, { fetchImpl: flaky })).toEqual([]);
});

it.each(['/search', '-3-t-ctrl'])('waits as long as a busy MeteoSwiss server asks for %s', async path => {
  const fetchImpl = transport(), asked: number[] = [];
  let busy: string | undefined;
  const flaky: typeof fetch = async (input, init) => {
    const key = `${String(input)} ${String(init?.body)} ${new Headers(init?.headers).get('range')}`;
    if (String(input).includes(path) && (busy ??= key) === key && asked.push(Date.now()) === 1) return new Response(null, { status: 503, headers: { 'retry-after': '30' } });
    return await fetchImpl(input, init);
  };
  const session = temp.closeLater(await createSplitGribAcquisitionSession(source, { cycle, activeIndices, cacheDir: await cacheDirectory(), fetchImpl: flaky }));
  await onFakeClock(() => session.acquire(3));
  expect(asked[1]! - asked[0]!).toBeGreaterThanOrEqual(30_000);
});

it('keeps DWD and HRDPS cache file names', () => {
  // The name before MeteoSwiss message keys: the URL's last path segment, unsanitised.
  for (const model of ['icon-eu', 'icon', 'hrdps']) {
    const configuredSource = splitSource(getProduct(model)!), run = model === 'icon' ? '2026-11-13T00:00:00.000Z' : cycle;
    for (const field of Object.keys(configuredSource.specs)) {
      const spec = configuredSource.specs[field]!, level = spec.kind === 'isobaric-level' ? configuredSource.pressureLevelsHpa[0]
        : spec.kind === 'model-level' || spec.kind === 'half-level' || field === configuredSource.fields.halfLevelHeight ? configuredSource.halfLevels.at(-1)! - (spec.kind === 'model-level' ? 1 : 0) : null;
      const url = splitGribFieldUrl(configuredSource, field, run, { hour: 3, level }), hash = createHash('sha256').update(url).digest('hex');
      expect(splitGribCachePath('c', url)).toBe(join('c', 'objects', `${hash.slice(0, 16)}-${url.split('/').at(-1)}`));
    }
  }
});

it('lists every missing field step, and admission waits on them', async () => {
  expect(await stacCycleMissing(source, cycle, { fetchImpl: transport() })).toEqual([]);
  const missing = await stacCycleMissing(source, cycle, { fetchImpl: transport({ missing: (field, hour) => field === 'W' && hour === 5 }) });
  expect(missing).toEqual(['W f005']);
  await expect(admitSplitGribRun(source, cycle, { fetchImpl: transport() })).resolves.toBe(cycle);
});

// Section 4 of live ICON-CH1 control objects (2026-12-26 09Z, +7 h): templates 4.11 and 4.1, times in minutes.
const LIVE_SECTION_4 = {
  TOT_PREC: '0000003d040000000b013404008d0000000000000000010000000000ffffffffffffc0000b07ea0c1a1000000100000000010200000001a4ff00000000',
  VMAX_10M: '0000003d040000000b021604008d000000000000016867000000000affffffffffffc0000b07ea0c1a10000001000000000202000000003cff00000000',
  ASHFL_S: '0000003d040000000b000b04008d0000000000000000010000000000ffffffffffffc0000b07ea0c1a1000000100000000000200000001a4ff00000000',
  ALHFL_S: '0000003d040000000b000a04008d0000000000000000010000000000ffffffffffffc0000b07ea0c1a1000000100000000000200000001a4ff00000000',
  P: '0000003d0400060001030004008d00000000000001a4960000000001960000000002c0000b42a20000408000006fa9e9b58ad45b2a947c0e86aadb2de0'
};

it.each([
  { field: 'TOT_PREC', template: 8, start: 0, end: 7, process: 1 },
  { field: 'VMAX_10M', template: 8, start: 6, end: 7, process: 2 },
  { field: 'ASHFL_S', template: 8, start: 0, end: 7, process: 0 },
  { field: 'ALHFL_S', template: 8, start: 0, end: 7, process: 0 },
  { field: 'P', template: 0, start: 7, end: 7, process: null }
])('reads the live ICON-CH1 $field window and statistic', ({ field, template, start, end, process }) => {
  const s3 = gribSection(3, 35, [[6, 4, 4], [12, 2, 101], [14, 1, 6], [17, 1, 1], [18, 1, 1]]);
  s3.bytes.set(Buffer.from(UUID, 'hex'), 19);
  const s4 = Buffer.from(LIVE_SECTION_4[field as keyof typeof LIVE_SECTION_4], 'hex');
  const s5 = gribSection(5, 21, [[5, 4, 4], [19, 1, 8]]);
  const s7 = gribSection(7, 9);
  const bytes = gribMessage([gribSection(1, 21, [[5, 2, 215], [12, 2, 2026], [14, 1, 12], [15, 1, 26], [16, 1, 9]]), s3,
    { bytes: s4 }, s5, gribSection(6, 6, [[5, 1, 255]]), s7]);
  const { product } = decodeSplitGribField(source, bytes, activeIndices);
  expect(product).toMatchObject({ templateNumber: template, startHour: start, endHour: end, statisticalProcessCode: process });
});

it('reads only the selected messages, as contiguous ranges at most four at a time', async () => {
  // Ten equal 32-byte messages; message i carries byte i after its header.
  const message = (i: number) => { const m = Buffer.alloc(32); m.write('GRIB'); m[7] = 2; m.writeBigUInt64BE(32n, 8); m[16] = i; m.write('7777', 28); return m; };
  const object = Buffer.concat(Array.from({ length: 10 }, (_, i) => message(i)));
  const ranges: string[] = [];
  let open = 0, peak = 0;
  const fetchImpl: typeof fetch = async (_url, init) => {
    const range = new Headers(init?.headers).get('range')!, [start, end] = range.slice(6).split('-').map(Number) as [number, number];
    ranges.push(range); open += 1; peak = Math.max(peak, open);
    await new Promise(resolve => setTimeout(resolve, 5)); open -= 1;
    return new Response(new Uint8Array(object.subarray(start, end + 1)), { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${object.length}` } });
  };
  const read = await readUniformMessages('https://objects.test/x.grib2?sig', 10, [9, 0, 2, 4, 5, 6, 7, 8], { fetchImpl });
  expect([...read.messages.keys()].sort((a, b) => a - b)).toEqual([0, 2, 4, 5, 6, 7, 8, 9]);
  for (const [index, bytes] of read.messages) expect(bytes[16]).toBe(index);
  // Messages 1 and 3 are skipped; runs are cut at ceil(8 / 4) = 2 messages.
  expect(ranges.sort()).toEqual(['bytes=0-15', 'bytes=0-31', 'bytes=128-191', 'bytes=192-255', 'bytes=256-319', 'bytes=64-95']);
  expect(peak).toBeLessThanOrEqual(4);
  expect(read.bytes).toBe(16 + 8 * 32);
});

it('reads a recorded MeteoSwiss search page at the stable keys av-clock probes', async () => {
  // The same file is av-clock test/fixtures/meteoswiss-stac-search.json: CH2 T, 26 Dec 12Z, trimmed, signatures redacted.
  const page = await readFile(new URL('./fixtures/meteoswiss-stac-search.json', import.meta.url), 'utf8');
  const ch2 = splitSource(getProduct('icon-ch2')!);
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl: typeof fetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init!.body)));
    return bodies.length === 1 ? new Response(page) : Response.json({ type: 'FeatureCollection', features: [], links: [] });
  };
  const resolver = createStacResolver(ch2, '2026-12-26T12:00:00Z', { fetchImpl });
  expect(await resolver.object('T', 120)).toMatch(/^https:\/\/rgw\.cscs\.ch\/cscs\.meteoswiss\.ogd\.nwp\/icon-ch2-eps-202612261200-120-t-ctrl\.grib2\?/);
  expect(bodies[1]).toMatchObject({ cursor: 'cD02NjA1OTA1OA==', 'forecast:variable': 'T' });
  expect(await resolver.object('T', 33)).toContain('/icon-ch2-eps-202612261200-33-t-ctrl.grib2?');
  expect(bodies).toHaveLength(2);
});

it('refuses a message selection larger than one read may hold, before reading it', async () => {
  const ranges: string[] = [];
  const fetchImpl: typeof fetch = async (_url, init) => {
    ranges.push(new Headers(init?.headers).get('range')!);
    // 81 messages of 4 MB: the header alone; 81 x 4 MB exceeds the 256 MB bound.
    const head = Buffer.alloc(16); head.write('GRIB'); head[7] = 2; head.writeBigUInt64BE(4n << 20n, 8);
    return new Response(new Uint8Array(head), { status: 206, headers: { 'content-range': `bytes 0-15/${81 * (4 << 20)}` } });
  };
  await expect(readUniformMessages('https://objects.test/w.grib2', 81, Array.from({ length: 81 }, (_, i) => i), { fetchImpl }))
    .rejects.toThrow(/selection out of bounds/);
  expect(ranges).toEqual(['bytes=0-15']);
});

it('checks icon-ch2 tail companion hours for statistical fluxes and precipitation only', async () => {
  const ch2 = splitSource(getProduct('icon-ch2')!);
  const ch2Cycle = '2026-11-13T06:00:00.000Z';
  const ch2Stac = ch2.upstream.stac!;
  const allHours = Array.from({ length: 120 }, (_, i) => i + 1);
  const makeFetch = (missing?: (field: string, hour: number) => boolean) => vi.fn<typeof fetch>(async (_input, init) => {
    const body = JSON.parse(String(init!.body)) as Record<string, unknown>, field = String(body['forecast:variable']);
    const hours = allHours.filter(hour => !missing?.(field, hour));
    const features = hours.map(hour => ({
      properties: { 'forecast:reference_datetime': ch2Cycle, 'forecast:horizon': horizon(hour), 'forecast:variable': field, 'forecast:perturbed': false },
      assets: { a: { href: `${ch2Stac.objectBaseUrl}${ch2Stac.objectPrefix}-202611130600-${hour}-${field.toLowerCase()}-ctrl.grib2?Signature=x` } }
    }));
    return Response.json({ features, links: [] });
  });

  // Complete cycle passes when all forecast + companion hours exist.
  expect(await stacCycleMissing(ch2, ch2Cycle, { fetchImpl: makeFetch() })).toEqual([]);

  // Missing f074/f119 on companion fields are flagged; missing f074/f119 on non-companion fields (T, VMAX_10M) are ignored.
  const missing = await stacCycleMissing(ch2, ch2Cycle, {
    fetchImpl: makeFetch((field, hour) =>
      (field === 'ASHFL_S' && hour === 74)
      || (field === 'ALHFL_S' && hour === 119)
      || (field === 'TOT_PREC' && (hour === 74 || hour === 119))
      || ((field === 'T' || field === 'VMAX_10M') && (hour === 74 || hour === 119)))
  });
  expect(missing).toEqual(['ALHFL_S f119', 'ASHFL_S f074', 'TOT_PREC f074', 'TOT_PREC f119']);

  // Without precip-rate enabled, precipitation companion hours are omitted.
  const ch2Product = getProduct('icon-ch2')!;
  const ch2NoPrecip = splitSource({ ...ch2Product, layers: ch2Product.layers.filter(layer => layer !== 'precip-rate') });
  const withoutPrecip = await stacCycleMissing(ch2NoPrecip, ch2Cycle, {
    fetchImpl: makeFetch((field, hour) => field === 'TOT_PREC' && (hour === 74 || hour === 119))
  });
  expect(withoutPrecip).toEqual([]);

  // With non-null statisticsResetHours, hours right after a reset boundary (f007 -> reset at 6h) need no companion, while mid-window hours (f010 -> f009) still do.
  const ch2Reset = splitSource({
    ...ch2Product,
    forecast: { ...ch2Product.forecast, statisticsResetHours: 6, hours: [1, 7, 10] }
  });
  const resetMissing = await stacCycleMissing(ch2Reset, ch2Cycle, {
    fetchImpl: makeFetch((field, hour) => field === 'ASHFL_S' && (hour === 6 || hour === 9))
  });
  expect(resetMissing).toEqual(['ASHFL_S f009']);

  // Instantaneous fluxes (template 0) need no companion hours while statistical precipitation still does.
  const ch2Upstream = ch2Product.upstream as { fields: { sensibleHeatFlux: Record<string, unknown>; latentHeatFlux: Record<string, unknown> } };
  const { statistic: _s1, ...instSensible } = ch2Upstream.fields.sensibleHeatFlux;
  const { statistic: _s2, ...instLatent } = ch2Upstream.fields.latentHeatFlux;
  const ch2InstantFlux = splitSource({
    ...ch2Product,
    upstream: {
      ...ch2Upstream,
      fields: { ...ch2Upstream.fields, sensibleHeatFlux: instSensible, latentHeatFlux: instLatent }
    }
  });
  const instantMissing = await stacCycleMissing(ch2InstantFlux, ch2Cycle, {
    fetchImpl: makeFetch((field, hour) => (field === 'ASHFL_S' || field === 'ALHFL_S' || field === 'TOT_PREC') && hour === 74)
  });
  expect(instantMissing).toEqual(['TOT_PREC f074']);
});

it('searches STAC variables concurrently up to four and short-circuits on stopOnMissing without aborting caller signal', async () => {
  const baseFetch = transport();
  let active = 0, peak = 0, release = () => {}, reached = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const full = new Promise<void>(resolve => { reached = resolve; });
  const concurrentFetch = vi.fn<typeof fetch>(async (input, init) => {
    active += 1; peak = Math.max(peak, active);
    if (active === 4) reached();
    try { await gate; return await baseFetch(input, init); } finally { active -= 1; }
  });
  const pending = stacCycleMissing(source, cycle, { fetchImpl: concurrentFetch });
  await full;
  expect(peak).toBe(4);
  release();
  expect(await pending).toEqual([]);

  // With stopOnMissing, an incomplete first variable aborts in-flight siblings and skips remaining variables.
  const caller = new AbortController();
  const searched: string[] = [];
  let siblingAborted = 0;
  let releaseSiblings = () => {};
  const siblingWait = new Promise<void>(resolve => { releaseSiblings = resolve; });
  const shortCircuitFetch = vi.fn<typeof fetch>(async (input, init) => {
    const body = JSON.parse(String(init!.body)) as Record<string, unknown>, field = String(body['forecast:variable']);
    searched.push(field);
    if (field === 'ALHFL_S') {
      return Response.json({ features: [], links: [] });
    }
    return await new Promise<Response>((resolve, reject) => {
      const onAbort = () => { siblingAborted += 1; reject(init!.signal!.reason); };
      if (init!.signal!.aborted) { onAbort(); return; }
      init!.signal!.addEventListener('abort', onAbort, { once: true });
      void siblingWait.then(() => {
        init!.signal!.removeEventListener('abort', onAbort);
        resolve(Response.json({ features: [], links: [] }));
      });
    });
  });
  const shortMissing = await stacCycleMissing(source, cycle, { fetchImpl: shortCircuitFetch, signal: caller.signal, stopOnMissing: true });
  releaseSiblings();
  expect(shortMissing[0]).toBe('ALHFL_S f001');
  expect(searched.length).toBeLessThanOrEqual(4);
  expect(siblingAborted).toBeGreaterThan(0);
  expect(caller.signal.aborted).toBe(false);

  // Default stopOnMissing=false still reports missing steps across every variable.
  const fullMissing = await stacCycleMissing(source, cycle, {
    fetchImpl: transport({ missing: (field, hour) => (field === 'ALHFL_S' && hour === 1) || (field === 'W' && hour === 5) })
  });
  expect(fullMissing).toEqual(['ALHFL_S f001', 'W f005']);

  // Caller abort still rejects with the caller's reason when stopOnMissing is enabled.
  const abortedCaller = new AbortController();
  const abortingFetch = vi.fn<typeof fetch>(async (_input, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
  }));
  const callerPending = stacCycleMissing(source, cycle, { fetchImpl: abortingFetch, signal: abortedCaller.signal, stopOnMissing: true });
  abortedCaller.abort(new Error('caller cancelled'));
  await expect(callerPending).rejects.toThrow('caller cancelled');

  // Discovery falls back quickly from an incomplete candidate cycle without searching every variable.
  const discoverySearched: string[] = [];
  const discoveryFetch = vi.fn<typeof fetch>(async (input, init) => {
    const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
    const ref = String(body['forecast:reference_datetime']);
    const field = String(body['forecast:variable']);
    if (ref === '2026-11-13T12:00:00.000Z') {
      discoverySearched.push(field);
      return Response.json({ features: [], links: [] });
    }
    return await baseFetch(input, init);
  });
  expect(await discoverSplitGribRun(source, { now: new Date('2026-11-13T17:00:00.000Z'), fetchImpl: discoveryFetch })).toBe(cycle);
  expect(discoverySearched.length).toBeLessThanOrEqual(4);

  // A fatal HTTP 403 on one variable immediately aborts in-flight siblings without replacing the error.
  let siblingsAbortedOn403 = 0;
  const fatalSearched: string[] = [];
  let release403Siblings = () => {};
  const wait403 = new Promise<void>(resolve => { release403Siblings = resolve; });
  const fatalFetch = vi.fn<typeof fetch>(async (_input, init) => {
    const body = JSON.parse(String(init!.body)) as Record<string, unknown>, field = String(body['forecast:variable']);
    fatalSearched.push(field);
    if (field === 'ALHFL_S') return new Response(null, { status: 403 });
    return await new Promise<Response>((resolve, reject) => {
      const onAbort = () => { siblingsAbortedOn403 += 1; reject(init!.signal!.reason); };
      if (init!.signal!.aborted) { onAbort(); return; }
      init!.signal!.addEventListener('abort', onAbort, { once: true });
      void wait403.then(() => {
        init!.signal!.removeEventListener('abort', onAbort);
        resolve(Response.json({ features: [], links: [] }));
      });
    });
  });
  await expect(stacCycleMissing(source, cycle, { fetchImpl: fatalFetch })).rejects.toThrow(/HTTP 403/);
  release403Siblings();
  expect(fatalSearched.length).toBeLessThanOrEqual(4);
  expect(siblingsAbortedOn403).toBeGreaterThan(0);
});

it('aborts in-flight and queued STAC prefetches immediately when a frame fails without poisoning session state', async () => {
  const cacheDir = await cacheDirectory();
  const baseFetch = transport({
    change: (selected, bytes) => selected.field === 'PS' && selected.hour === 3
      ? fieldBytes(source.specs.PS!, selected, values(selected), { stampHour: 9 })
      : bytes
  });
  const hour3Reads: string[] = [], heldSearches: (() => void)[] = [];
  let holding = true, psSearched = false, psRead = false, readsBeforePs = 0, abortedInFlight = 0;
  let onSiblingInFlight = () => {};
  const siblingInFlight = new Promise<void>(resolve => { onSiblingInFlight = resolve; });
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.href === `${stac.endpoint}/search` && !psRead) {
      // Until PS's read starts, hold T_2M's search, and every other search after PS's, so objects queue behind PS's read.
      // T_2M has no companion hour, so holding it takes one lookup slot and PS's search always gets another.
      const field = String((JSON.parse(String(init!.body)) as Record<string, unknown>)['forecast:variable']);
      if (field === 'PS') psSearched = true;
      else if (psSearched || field === 'T_2M') await new Promise<void>(release => { heldSearches.push(release); });
    }
    const object = /^\/nwp\/icon-test-202611130600-3-([a-z0-9_]+)-ctrl\.grib2$/.exec(url.pathname)?.[1]?.toUpperCase();
    if (object && !hour3Reads.includes(object)) hour3Reads.push(object);
    if (object === 'PS' && !psRead) {
      psRead = true;
      readsBeforePs = hour3Reads.length - 1;
      for (const release of heldSearches.splice(0)) release();
      // PS's failure lands while the next read holds the other slot.
      await siblingInFlight;
    } else if (holding && object && object !== 'PS' && psRead && hour3Reads.indexOf(object) > readsBeforePs) {
      onSiblingInFlight();
      return await new Promise<Response>((_resolve, reject) => {
        const onAbort = () => { abortedInFlight += 1; reject(init!.signal!.reason); };
        if (init!.signal!.aborted) { onAbort(); return; }
        init!.signal!.addEventListener('abort', onAbort, { once: true });
      });
    }
    return await baseFetch(input, init);
  });

  const session = temp.closeLater(await createSplitGribAcquisitionSession(source, { cycle, activeIndices, cacheDir, fetchImpl }));
  await expect(session.acquire(3)).rejects.toThrow(/reference time mismatch/);
  // Reads started after PS's are aborted mid-flight: one per read slot, none from the queue.
  const readsAfterPs = hour3Reads.length - readsBeforePs - 1;
  expect(abortedInFlight).toBe(readsAfterPs);
  expect(readsAfterPs).toBeGreaterThanOrEqual(1);
  expect(readsAfterPs).toBeLessThanOrEqual(2);
  const cachedFiles = await readdir(join(cacheDir, 'objects'));
  expect(cachedFiles.some(name => name.endsWith('.tmp'))).toBe(false);

  // No queued prefetch resumes once the frame's reads settle.
  const readsAtFailure = hour3Reads.length;
  await Promise.allSettled(fetchImpl.mock.results.map(result => result.value));
  await new Promise(resolve => setImmediate(resolve));
  expect(hour3Reads.length).toBe(readsAtFailure);
  holding = false;

  // Subsequent frame on the same session succeeds cleanly and reuses already-staged constants.
  const staticReadsBefore = fetchImpl.mock.calls.filter(([url]) => new URL(String(url)).pathname.startsWith('/static/')).length;
  const frame4 = await session.acquire(4);
  expect([...frame4.tempK[0]!]).toEqual([273, 275, 274, 272]);
  const staticReadsAfter = fetchImpl.mock.calls.filter(([url]) => new URL(String(url)).pathname.startsWith('/static/')).length;
  expect(staticReadsAfter).toBe(staticReadsBefore);
});

it('aborts sibling prefetches and wakes runConcurrent immediately when a later prefetched STAC object rejects', async () => {
  const cacheDir = await cacheDirectory();
  const baseFetch = transport({ missing: (field, hour) => field === 'W' && hour === 3 });
  const startedHour3Objects = new Set<string>();
  let blockedRunConcurrentSlots = 0;
  let abortedInFlight = 0;
  let onBothBlocked = () => {};
  const bothBlocked = new Promise<void>(resolve => { onBothBlocked = resolve; });
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.href === `${stac.endpoint}/search`) {
      const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
      // Hold W's search until PS and T_2M fill both object slots (and both runConcurrent workers at concurrency 2).
      if (body['forecast:variable'] === 'W') await bothBlocked;
      return await baseFetch(input, init);
    }
    const match = /^\/nwp\/icon-test-202611130600-3-([a-z0-9_]+)-ctrl\.grib2$/.exec(url.pathname);
    if (match) {
      const field = match[1]!.toUpperCase();
      startedHour3Objects.add(field);
      if (field === 'PS' || field === 'T_2M') {
        blockedRunConcurrentSlots += 1;
        if (blockedRunConcurrentSlots === 2) onBothBlocked();
        return await new Promise<Response>((_resolve, reject) => {
          const onAbort = () => { abortedInFlight += 1; reject(init!.signal!.reason); };
          if (init!.signal!.aborted) { onAbort(); return; }
          init!.signal!.addEventListener('abort', onAbort, { once: true });
        });
      }
    }
    return await baseFetch(input, init);
  });

  const session = temp.closeLater(await createSplitGribAcquisitionSession(source, {
    cycle, activeIndices, cacheDir, fetchImpl, concurrency: 2
  }));
  await expect(session.acquire(3)).rejects.toThrow(/MeteoSwiss STAC has no W f3/);
  expect(abortedInFlight).toBe(2);
  // Only the two blocked slots (plus any fast slip-ins before they filled) ran; remaining queued objects bailed out.
  expect(startedHour3Objects.has('W')).toBe(false);
  expect(startedHour3Objects.size).toBeLessThan(13);
});

it('decodes HHL constants with a non-zero scaleFactorOfFirstFixedSurface', async () => {
  expect(fixedSurfaceValue(0, 3)).toBe(3);
  expect(fixedSurfaceValue(4, 30_000)).toBe(3);
  expect(fixedSurfaceValue(-1, 2)).toBe(20);
  expect(fixedSurfaceValue(undefined, 3)).toBeNull();

  const fetchImpl = transport({
    change: (selected, bytes) => selected.field === 'HHL'
      ? fieldBytes(source.specs.HHL!, selected, values(selected), { stampHour: 9, firstSurfaceScale: 4 })
      : bytes
  });
  const session = temp.closeLater(await createSplitGribAcquisitionSession(source, { cycle, activeIndices, cacheDir: await cacheDirectory(), fetchImpl }));
  const frame = await session.acquire(3);
  expect([...frame.hgtM[0]!]).toEqual([120, 140, 130, 110]);
});
