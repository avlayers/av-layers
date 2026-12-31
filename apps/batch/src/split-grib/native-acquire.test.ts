import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { getProduct } from '@av/contracts/models';
import { createNormalizedFrameTarget } from '../provider.js';
import { createSplitGribAcquisitionSession } from './acquire.js';
import { splitGribRunSentinelUrls } from './discover.js';
import { omegaFromGeometricWPaS, specificHumidityFromDewPointKgKg } from '@av/thermodynamics';
import { splitGribFieldUrl } from './fields.js';
import { splitSource, type SplitSource } from './source.js';
import { gribMessage, gribSection, gribSurface, signed16, type GribField } from '~tests/sources-grib.js';
import { useTempDirs } from '~tests/temp-dirs.js';

const cycle = '2026-11-13T06:00:00.000Z';
const product = getProduct('icon-eu')!;
const configured = splitSource(product);
const source = splitSource({ ...product,
  grid: { kind: 'regular-latlon', width: 2, height: 2, lat0: 50, lon0: 10, dx: 0.0625, dy: -0.0625,
    earthRadiusM: 6371229, wrapLongitude: false },
  capabilities: { ...product.capabilities, maxVerticalLevels: 1 },
  upstream: { ...configured.upstream, modelLevels: [74], nativeGrid: { ...configured.upstream.nativeGrid!, pointCount: 4 },
    auxSurface: { u10mMps: configured.upstream.auxSurface!.u10mMps!, v10mMps: configured.upstream.auxSurface!.v10mMps! },
    auxLevels: { uWindMps: configured.upstream.auxLevels!.uWindMps!, vWindMps: configured.upstream.auxLevels!.vWindMps!, omegaPaS: configured.upstream.auxLevels!.omegaPaS! } }
});
const activeIndices = Uint32Array.of(0, 1, 2, 3);
const temp = useTempDirs(), cacheDirectory = () => temp.dir('native-acquire-');
function coordinateCachePath(cacheDir: string, field: string) {
  const url = splitGribFieldUrl(source, field, cycle), hash = createHash('sha256').update(url).digest('hex').slice(0, 16);
  return join(cacheDir, 'objects', `${hash}-PT000H00M.grib2`);
}

type Request = { field: string; hour: number; level: number | null };
function request(url: string): Request {
  const path = new URL(url).pathname;
  const match = /\/p\/([^/]+)(?:\/lvt1\/150\/lv1\/(\d+))?\/r\/2026-11-13T06%3A00\/s\/PT(\d{3})H00M\.grib2$/.exec(path);
  if (!match) throw new Error(`Unexpected native field URL ${url}`);
  return { field: match[1]!, level: match[2] ? Number(match[2]) : null, hour: Number(match[3]) };
}

function values({ field, hour, level }: Request): readonly number[] {
  if (field === 'CLAT') return [49.9375, 50, 49.9375, 50];
  if (field === 'CLON') return [10.0625, 10, 10, 10.0625];
  const offset = { HSURF: 100, HHL: level === 75 ? 100 : 120, T_2M: 280, QV_2M: 1 / 256, TD_2M: 275, QV: 1 / 256,
    PS: 100000, T: 270, P: 99000, U: -2, V: 4, U_10M: -2, V_10M: 4, W: level === 75 ? 3 : 1 }[field];
  return Array.from({ length: 4 }, (_, cell) => {
    if (field === 'ASHFL_S') return -10 * (hour - 1) - cell;
    if (field === 'ALHFL_S') return -10 * (hour + 1) - cell;
    if (field === 'TOT_PREC') return hour * (cell + 1);
    if (offset === undefined) throw new Error(`Unexpected fixture field ${field}`);
    return offset + (field === 'QV_2M' || field === 'QV' ? 0 : field === 'V' || field === 'V_10M' ? -cell : field === 'HSURF' || field === 'HHL' ? 10 * cell : cell);
  });
}

// Four native cells in SE, NW, SW, NE order exercise the adapter's spatial join.
function fieldBytes(spec: SplitSource['specs'][string], selected: Request, data: readonly (number | null)[]): Buffer {
  const template = spec.templateNumber, coded = data.filter((value): value is number => value !== null), reference = Math.min(...coded);
  const scale = selected.field === 'CLAT' || selected.field === 'CLON' ? -4 : 0, complete = coded.length === data.length;
  const s3 = gribSection(3, 35, [[6, 4, 4], [12, 2, 101], [14, 1, 6], [17, 1, 62], [18, 1, 1]]);
  s3.bytes.set(Buffer.from(configured.upstream.nativeGrid!.uuid, 'hex'), 19);
  const s4 = gribSection(4, template === 8 ? 58 : 34, [[7, 2, template], [9, 1, spec.parameterCategory], [10, 1, spec.parameterNumber], [11, 1, 2], [17, 1, 1],
    [18, 4, template === 8 ? 0 : selected.hour], [22, 1, spec.firstFixedSurfaceType], [24, 4, selected.level ?? spec.firstFixedSurfaceValue ?? 0],
    ...gribSurface(28, spec.secondFixedSurfaceType, spec.secondFixedSurfaceType === 255 ? null
      : spec.kind === 'model-level' ? selected.level! + 1 : spec.secondFixedSurfaceValue ?? 0),
    ...(template === 8 ? [[34, 2, 2026], [36, 1, 11], [37, 1, 13], [38, 1, 6 + selected.hour], [41, 1, 1], [46, 1, spec.statisticalProcessCode!], [47, 1, 2],
      [48, 1, 1], [49, 4, selected.hour], [53, 1, 255]] as GribField[] : [])]);
  const s5 = gribSection(5, 21, [[5, 4, coded.length], [15, 2, signed16(scale)], [19, 1, 8]]);
  s5.view.setFloat32(11, reference);
  const s6 = gribSection(6, complete ? 6 : 7, [[5, 1, complete ? 255 : 0]]);
  if (!complete) data.forEach((value, index) => { if (value !== null) s6.bytes[6]! |= 0x80 >> index; });
  const s7 = gribSection(7, 5 + coded.length);
  coded.forEach((value, index) => { s7.bytes[5 + index] = (value - reference) / 2 ** scale; });
  return Buffer.from(gribMessage([gribSection(1, 21, [[5, 2, 78], [12, 2, 2026], [14, 1, 11], [15, 1, 13], [16, 1, 6]]), s3, s4, s5, s6, s7]));
}

function transport(change?: (selected: Request, bytes: Buffer) => Buffer, from: SplitSource = source) {
  return vi.fn<typeof fetch>(async input => {
    const selected = request(String(input));
    const bytes = fieldBytes(from.specs[selected.field]!, selected, values(selected));
    return new Response(new Uint8Array(change ? change(selected, bytes) : bytes));
  });
}

it('uses v1 field, model-level and static paths and probes both coordinate objects', () => {
  const prefix = 'https://opendata.dwd.de/weather/nwp/v1/m/icon-eu/p/';
  expect(splitGribFieldUrl(configured, 'T_2M', cycle, { hour: 3 })).toBe(`${prefix}T_2M/r/2026-11-13T06%3A00/s/PT003H00M.grib2`);
  expect(splitGribFieldUrl(configured, 'T', cycle, { hour: 3, level: 74 })).toBe(`${prefix}T/lvt1/150/lv1/74/r/2026-11-13T06%3A00/s/PT003H00M.grib2`);
  expect(splitGribFieldUrl(configured, 'HHL', cycle, { hour: 120, level: 75 })).toBe(`${prefix}HHL/lvt1/150/lv1/75/r/2026-11-13T06%3A00/s/PT000H00M.grib2`);
  const urls = splitGribRunSentinelUrls(configured, cycle);
  for (const field of ['CLAT', 'CLON']) expect(urls).toContain(`${prefix}${field}/r/2026-11-13T06%3A00/s/PT000H00M.grib2`);
  expect(new Set(urls).size).toBe(urls.length);
  expect(urls.every(url => url.startsWith(prefix) && url.endsWith('.grib2'))).toBe(true);
});

it('maps whole columns and statistical companions into shared targets and replays the cache offline', async () => {
  const cacheDir = await cacheDirectory(), fetchImpl = transport();
  const session = await createSplitGribAcquisitionSession(source, { cycle, activeIndices, cacheDir, fetchImpl });
  const target = createNormalizedFrameTarget(4, 1, true, true);
  try {
    const frame = await session.acquire(3, target);
    expect(frame.grid).toEqual(source.grid); expect([...frame.activeIndices]).toEqual([...activeIndices]);
    expect(frame.terrainM).toBe(target.terrainM); expect(frame.temp2mK).toBe(target.temp2mK); expect(frame.pressurePa![0]).toBe(target.pressurePa![0]);
    expect(frame.auxLevels!.uWindMps![0]!.values.buffer).toBeInstanceOf(SharedArrayBuffer);
    expect([...frame.terrainM]).toEqual([110, 130, 120, 100]); expect([...frame.hgtM[0]!]).toEqual([120, 140, 130, 110]);
    expect([...frame.temp2mK]).toEqual([281, 283, 282, 280]); expect([...frame.tempK[0]!]).toEqual([271, 273, 272, 270]);
    expect([...frame.surfacePressurePa]).toEqual([100001, 100003, 100002, 100000]); expect([...frame.pressurePa![0]!]).toEqual([99001, 99003, 99002, 99000]);
    expect([...frame.auxSurface!.u10mMps!.values]).toEqual([-1, 1, 0, -2]); expect([...frame.auxLevels!.vWindMps![0]!.values]).toEqual([3, 1, 2, 4]);
    expect([...frame.sensibleHeatFluxWm2]).toEqual([41, 43, 42, 40]); expect([...frame.latentHeatFluxWm2]).toEqual([61, 63, 62, 60]);
    expect([...frame.precipitationMmPerHour!]).toEqual([2, 4, 3, 1]);
    // Half levels 74 and 75 carry w = 1 + cell and 3 + cell m/s: level 74's omega is their mean, 2 + cell, at its own pressure and temperature.
    const omega = [...frame.auxLevels!.omegaPaS![0]!.values], pressure = [...frame.pressurePa![0]!], temperature = [...frame.tempK[0]!];
    const native = [3, 5, 4, 2]; // Native cells 1, 3, 2, 0, as the 10 m wind above shows.
    omega.forEach((value, i) => expect(value).toBeCloseTo(omegaFromGeometricWPaS(native[i]!, pressure[i]! / 100, temperature[i]! - 273.15, 0), 5));
    expect(omega.every(value => value < 0)).toBe(true);
    expect(frame.intervals.usedCompanion).toBe(true);
    expect(frame.receipt.nativeGrid).toMatchObject({ number: 62, pointCount: 4, uuid: configured.upstream.nativeGrid!.uuid });
    expect(frame.receipt.remapping).toBeDefined();
    expect(frame.receipt.objects).toEqual(expect.arrayContaining(['CLAT', 'CLON'].map(field => expect.objectContaining({ field, hour: 0, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }))));
    await session.acquire(4);
    const requests = fetchImpl.mock.calls.map(([url]) => request(String(url)));
    for (const field of ['CLAT', 'CLON', 'HSURF']) expect(requests.filter(item => item.field === field)).toHaveLength(1);
    for (const field of ['ASHFL_S', 'ALHFL_S', 'TOT_PREC']) expect(requests.filter(item => item.field === field && item.hour === 3)).toHaveLength(1);
  } finally { await session.close(); }
  const offlineFetch = vi.fn<typeof fetch>();
  const offline = temp.closeLater(await createSplitGribAcquisitionSession(source, { cycle, activeIndices, cacheDir, fetchImpl: offlineFetch, offline: true }));
  expect([...(await offline.acquire(3)).tempK[0]!]).toEqual([271, 273, 272, 270]);
  expect(offline.stats.downloads).toBe(0); expect(offline.stats.cacheHits).toBeGreaterThan(0); expect(offlineFetch).not.toHaveBeenCalled();
});

it.each(['coordinate parameter', 'weather grid UUID'] as const)('rejects inconsistent %s before returning a frame', async failure => {
  const cacheDir = await cacheDirectory();
  const fetchImpl = transport((selected, bytes) => {
    if (failure === 'coordinate parameter' && selected.field === 'CLAT') bytes[16 + 21 + 35 + 10] = 2;
    if (failure === 'weather grid UUID' && selected.field === 'T') bytes[16 + 21 + 19]! ^= 1;
    return bytes;
  });
  const session = await createSplitGribAcquisitionSession(source, { cycle, activeIndices, cacheDir, fetchImpl });
  try { await expect(session.acquire(3)).rejects.toThrow(failure === 'coordinate parameter' ? /parameter\/template mismatch/ : /native grid identity mismatch/); }
  finally { await session.close(); }
});

it.each([
  { failure: 'missing latitude', field: 'CLAT', data: [49.9375, null, 49.9375, 50] },
  { failure: 'latitude range', field: 'CLAT', data: [91, 91, 91, 91] },
  { failure: 'longitude range', field: 'CLON', data: [181, 181, 181, 181] }
])('rejects $failure before caching and retries corrected coordinates in the same session', async ({ field, data }) => {
  const cacheDir = await cacheDirectory();
  let invalid = true;
  const fetchImpl = transport((selected, bytes) => invalid && selected.field === field
    ? fieldBytes(source.specs[field]!, selected, data) : bytes);
  const session = temp.closeLater(await createSplitGribAcquisitionSession(source, { cycle, activeIndices, cacheDir, fetchImpl }));
  await expect(session.acquire(3)).rejects.toThrow(/Invalid native coordinate/);
  await expect(readFile(coordinateCachePath(cacheDir, field))).rejects.toMatchObject({ code: 'ENOENT' });
  invalid = false;
  expect([...(await session.acquire(3)).terrainM]).toEqual([110, 130, 120, 100]);
  // A body that fails validation is read once more before the frame fails.
  expect(fetchImpl.mock.calls.filter(([url]) => request(String(url)).field === field)).toHaveLength(3);
});

it('carries a native bitmap through the donor map and pairs missing wind components', async () => {
  const cacheDir = await cacheDirectory();
  const fetchImpl = transport((selected, bytes) => selected.field === 'T' || selected.field === 'V'
    ? fieldBytes(source.specs[selected.field]!, selected, [null, ...values(selected).slice(1)]) : bytes);
  const session = temp.closeLater(await createSplitGribAcquisitionSession(source, { cycle, activeIndices, cacheDir, fetchImpl }));
  const frame = await session.acquire(3, createNormalizedFrameTarget(4, 1, true, true));
  expect([...frame.tempK[0]!]).toEqual([271, 273, 272, NaN]); expect([...frame.missing.temp[0]!]).toEqual([0, 0, 0, 1]);
  expect([...frame.auxLevels!.uWindMps![0]!.values]).toEqual([-1, 1, 0, NaN]);
  expect([...frame.auxLevels!.uWindMps![0]!.missing]).toEqual([0, 0, 0, 1]);
  expect([...frame.auxLevels!.vWindMps![0]!.missing]).toEqual([0, 0, 0, 1]);
  await session.close();
});

it.each(['UUID', 'missingness', 'range'] as const)('rejects cached coordinate %s offline and repairs it through the normal loader', async failure => {
  const cacheDir = await cacheDirectory(), fetchImpl = transport();
  const session = await createSplitGribAcquisitionSession(source, { cycle, activeIndices, cacheDir, fetchImpl });
  try { await session.acquire(3); } finally { await session.close(); }
  const path = coordinateCachePath(cacheDir, 'CLON');
  const bytes = failure === 'UUID' ? await readFile(path)
    : fieldBytes(source.specs.CLON!, { field: 'CLON', level: null, hour: 0 }, failure === 'missingness' ? [10.0625, null, 10, 10.0625] : [181, 181, 181, 181]);
  if (failure === 'UUID') bytes[16 + 21 + 19]! ^= 1;
  await writeFile(path, bytes);
  fetchImpl.mockClear();
  const offline = await createSplitGribAcquisitionSession(source, { cycle, activeIndices, cacheDir, fetchImpl, offline: true });
  try { await expect(offline.acquire(3)).rejects.toThrow(/offline cache miss or invalid object.*CLON/); }
  finally { await offline.close(); }
  expect(fetchImpl).not.toHaveBeenCalled();
  const repaired = await createSplitGribAcquisitionSession(source, { cycle, activeIndices, cacheDir, fetchImpl });
  try { expect([...(await repaired.acquire(3)).terrainM]).toEqual([110, 130, 120, 100]); }
  finally { await repaired.close(); }
  expect(fetchImpl).toHaveBeenCalledTimes(1); expect(request(String(fetchImpl.mock.calls[0]![0])).field).toBe('CLON');
});

it('aborts coordinate acquisition on close and starts no weather requests', async () => {
  const cacheDir = await cacheDirectory();
  let started!: () => void;
  const pendingRequest = new Promise<void>(resolve => { started = resolve; });
  const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true }); started();
  }));
  const session = await createSplitGribAcquisitionSession(source, { cycle, activeIndices, cacheDir, fetchImpl });
  const pending = session.acquire(3), rejected = expect(pending).rejects.toThrow(/closed/);
  await pendingRequest; await session.close(); await rejected;
  expect(fetchImpl.mock.calls.every(([url]) => ['CLAT', 'CLON'].includes(request(String(url)).field))).toBe(true);
  await expect(session.acquire(3)).rejects.toThrow(/closed/);
});

it('converts 2 m dewpoint to specific humidity and derives boundary-layer height for sources without them', async () => {
  const { auxSurface, ...upstream } = source.upstream;
  const derived = splitSource({ ...source.model, upstream: { ...upstream,
    fields: { ...configured.upstream.fields, specificHumidity2m: { field: 'TD_2M', kind: 'single-level', parameter: [0, 6], surface: [103, 2], conversion: 'dewpoint-to-specific-humidity' } },
    auxSurface: { u10mMps: auxSurface!.u10mMps!, v10mMps: auxSurface!.v10mMps! },
    auxLevels: { ...upstream.auxLevels, spfhKgKg: configured.upstream.auxLevels!.spfhKgKg! },
    derivedSurface: { pblHeightM: 'bulk-richardson' } } });
  // Native cell 0 has no surface pressure and no level humidity.
  const cacheDir = await cacheDirectory(), fetchImpl = transport((selected, bytes) =>
    selected.field === 'TD_2M' ? fieldBytes(derived.specs.TD_2M!, selected, values(selected).map(value => value - 5))
      : selected.field === 'PS' || selected.field === 'QV' ? fieldBytes(derived.specs[selected.field]!, selected, [null, ...values(selected).slice(1)]) : bytes, derived);
  const session = temp.closeLater(await createSplitGribAcquisitionSession(derived, { cycle, activeIndices, cacheDir, fetchImpl }));
  const frame = await session.acquire(3, createNormalizedFrameTarget(4, 1, true, true));
  const dewPoint = [271, 273, 272], pressure = [100001, 100003, 100002], pbl = frame.auxSurface!.pblHeightM!;
  dewPoint.forEach((kelvin, i) => expect(frame.specificHumidity2mKgKg[i]).toBeCloseTo(specificHumidityFromDewPointKgKg(kelvin - 273.15,
    pressure[i]! / 100), 9));
  expect([...frame.missing.humidity2m]).toEqual([0, 0, 0, 1]);
  // One level, 10 m above terrain: the column never reaches the critical Richardson number and reports its top.
  expect([...pbl.values]).toEqual([10, 10, 10, NaN]);
  expect([...pbl.missing]).toEqual([0, 0, 0, 1]);
  expect(frame.receipt.derivedSurface).toEqual({ pblHeightM: 'bulk-richardson' });
});
