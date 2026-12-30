import { INDEXED_PRODUCT } from '~tests/model-fixtures.js';
import { NORTHERN_LAMBERT } from '~tests/lambert-fixtures.js';
import { gridVectorToEarth } from '@av/contracts';
import { indexedSource } from './source.js';
const profile = indexedSource(INDEXED_PRODUCT);
import { expect, it, vi } from 'vitest';
import { acquireIndexedGribFrame, createIndexedGribAcquisitionSession, estimateDecodeWorkingBytes } from './acquire.ts';
import { createIndexedGribProvider } from './provider.js';
import * as admission from './admission.ts';
import { indexedGribCurrentSpecs } from './fields.ts';
import { validAt } from './intervals.ts';
import { compactIndexedGribSamples, IndexedGribFieldSampler } from './sampling.ts';
import { IndexedGribTransport } from './transport.ts';
import type { IndexedGribFrameAcquisition } from './types.ts';
import { createNormalizedFrameTarget } from '../provider.js';
import { useTempDirs } from '~tests/temp-dirs.js';
import { laneBarrier } from '~tests/lane-barrier.js';

const temp = useTempDirs();

const cycle = '2026-10-30T00:00:00Z';

function source(configured = profile) {
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input), hour = Number(/\.f(\d{3})/.exec(url)![1]);
    const product = url.includes('pgrb2b.') ? 'secondary' : 'primary';
    const specs = indexedGribCurrentSpecs(configured, hour).filter(spec => spec.product === product);
    if (url.endsWith('.idx')) {
      const lines = specs.map((spec, i) => `${i + 1}:${i * 32}:d=2026103000:${spec.variable}:${spec.level}:${spec.forecast}:`);
      lines.push(`${specs.length + 1}:${specs.length * 32}:d=2026103000:DUMMY:surface:unused:`);
      return new Response(lines.join('\n'));
    }
    const range = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('range')!)!;
    const bytes = new Uint8Array(32); bytes[0] = hour; bytes[1] = Number(range[1]) / 32;
    return new Response(bytes, { status: 206, headers: { 'content-range': `bytes ${range[1]}-${range[2]}/100000` } });
  });
  vi.spyOn(admission, 'inspectIndexedGribField').mockImplementation((_profile, _bytes, options) => {
    const { spec } = options, instant = spec.statistic === 'instant';
    const interval = instant
      ? { kind: 'instant', start: validAt(cycle, options.expectedEndHour), end: validAt(cycle, options.expectedEndHour) }
      : { kind: 'window', start: validAt(cycle, options.expectedStartHour), end: validAt(cycle, options.expectedEndHour), process: spec.statistic === 'mean' ? 0 : 1, missingCount: 0,
          ranges: [{ process: spec.statistic === 'mean' ? 0 : 1, incrementType: 2, rangeUnit: 1, rangeLength: options.expectedEndHour - options.expectedStartHour, incrementUnit: 255, increment: 0 }] };
    const grid = { kind: 'latlon', gridKey: 'fixture-grid', ni: 1440, nj: 721, longitudeOfFirstGridPoint: 0, latitudeOfFirstGridPoint: 90, iDirectionIncrement: 0.25, jDirectionIncrement: 0.25, earthRadiusM: 6371229, gridDefinitionTemplateNumber: 0 };
    return { grid, packing: 3, packingError: 0, field: {}, receipt: {
      key: spec.key, kind: spec.kind, role: spec.role ?? 'current', variable: spec.variable, level: spec.level, forecastLabel: spec.forecast,
      ...(spec.outputUnit ? { normalization: { units: spec.outputUnit, scale: spec.scale, ...(spec.conversion ? { conversion: spec.conversion } : {}) } } : {}),
      interval, grid, identification: { year: 2026, month: 10, day: 30, hour: 0, minute: 0, second: 0 }, productMetadata: { typeOfGeneratingProcess: 2 }, unit: spec.statistic === 'mean' ? 'W/m2' : 'kg/m2',
    } } as unknown as admission.InspectedIndexedGribField;
  });
  const sample = vi.spyOn(IndexedGribFieldSampler.prototype, 'sample').mockImplementation(async (inspected, indices, destination, targetMissing) => {
    const previous = inspected.receipt.interval.end === validAt(cycle, 1);
    const value = inspected.receipt.key === 'precipitation' ? previous ? 99999.999 : 100000 : inspected.receipt.kind === 'sensible-flux' || inspected.receipt.kind === 'latent-flux' ? previous ? 100.0000001 : 150.00000005 : 1.23456789123;
    const values = new Float64Array(indices.length).fill(value);
    const missing = new Uint8Array(indices.length); if (indices.length > 1) missing[1] = 1;
    return compactIndexedGribSamples(values, missing, indices.length, destination, targetMissing);
  });
  return { fetchImpl, sample };
}
const withoutClock = (frame: IndexedGribFrameAcquisition) => ({ ...frame, capturedAt: '', receipt: { ...frame.receipt, capturedAt: '' } });

it('overlaps independent instantaneous decodes while preserving output and receipt order', async () => {
  const { fetchImpl, sample } = source();
  const original = sample.getMockImplementation()!;
  let active = 0, peak = 0, filled = laneBarrier(1);
  sample.mockImplementation(async (...args) => {
    active++; peak = Math.max(peak, active);
    // Terrain decodes alone before the frame fields, so only the frame fields wait for a second lane.
    try { if (args[0].receipt.kind !== 'terrain') await filled(); return await original(...args); }
    finally { active--; }
  });
  const options = { cycle, activeIndices: Uint32Array.of(0, 1), fetchImpl };
  const serial = await createIndexedGribAcquisitionSession(profile, { ...options, fetchConcurrency: 1, decodeConcurrency: 1 });
  const expected = await serial.acquire(1); await serial.close();
  expect(peak).toBe(1); peak = 0; filled = laneBarrier(2);
  const parallel = temp.closeLater(await createIndexedGribAcquisitionSession(profile, { ...options, fetchConcurrency: 2, decodeConcurrency: 2 }));
  expect(withoutClock(await parallel.acquire(1))).toEqual(withoutClock(expected));
  expect(peak).toBe(2);
  expect(parallel.stats.peakPrefetchBytes).toBe(2 * estimateDecodeWorkingBytes(profile, 32, 2));
  expect(active).toBe(0);
});

it('writes every normalized GFS field into the supplied shared slot with identical values', async () => {
  const { fetchImpl } = source(), options = { cycle, activeIndices: Uint32Array.of(0, 1), fetchImpl };
  const expected = await acquireIndexedGribFrame(profile, { ...options, hour: 2 });
  const slot = createNormalizedFrameTarget(2, profile.pressureLevels.length, false, true);
  const session = temp.closeLater(await createIndexedGribAcquisitionSession(profile, options));
  const frame = await session.acquire(2, slot);
  expect(withoutClock(frame)).toEqual(withoutClock(expected));
  expect(frame.terrainM).toBe(slot.terrainM);
  expect(frame.precipitationMmPerHour).toBe(slot.precipitationMmPerHour);
  expect(frame.missing.precipitation).toBe(slot.missing.precipitation);
  for (let i = 0; i < frame.hgtM.length; i++) {
    expect(frame.hgtM[i]).toBe(slot.hgtM[i]); expect(frame.tempK[i]).toBe(slot.tempK[i]);
    expect(frame.missing.hgt[i]).toBe(slot.missing.hgt[i]); expect(frame.missing.temp[i]).toBe(slot.missing.temp[i]);
  }
  expect(frame.terrainM.buffer).toBeInstanceOf(SharedArrayBuffer);
});

it('acquires only configured auxiliary fields and retains their caller-owned shared buffers', async () => {
  const configured = indexedSource({ ...INDEXED_PRODUCT, layers: [...INDEXED_PRODUCT.layers, 'cloud-cover-total'], upstream: { ...INDEXED_PRODUCT.upstream,
    parameters: { ...profile.upstream.parameters, TCDC: [6, 1, '%'], UGRD: [2, 2, 'm/s'], VGRD: [2, 3, 'm/s'] },
    auxSurface: { cloudTotalPct: { variable: 'TCDC', level: 'entire atmosphere', unit: '%', scale: 10, surface: [10, 0] } },
    auxLevels: { uWindMps: { variable: 'UGRD', unit: 'm/s' }, vWindMps: { variable: 'VGRD', unit: 'm/s' } }
  } });
  const { fetchImpl } = source(configured);
  const slot = createNormalizedFrameTarget(2, configured.pressureLevels.length, false, true);
  const session = temp.closeLater(await createIndexedGribAcquisitionSession(configured, { cycle, activeIndices: Uint32Array.of(0, 1), fetchImpl }));
  const first = await session.acquire(1, slot), surface = first.auxSurface!.cloudTotalPct!;
  expect(Object.keys(first.auxSurface!)).toEqual(['cloudTotalPct']);
  expect(surface.values[0]).toBeCloseTo(12.3456789);
  expect(surface.missing).toEqual(Uint8Array.of(0, 1));
  expect(surface.values.buffer).toBeInstanceOf(SharedArrayBuffer);
  expect(first.auxLevels!.uWindMps).toHaveLength(configured.pressureLevels.length);
  expect(first.auxLevels!.uWindMps![0]!.missing).toEqual(Uint8Array.of(0, 1));
  const second = await session.acquire(2, slot);
  expect(second.auxSurface!.cloudTotalPct!.values).toBe(surface.values);
  expect(second.auxLevels!.vWindMps![0]!.values).toBe(first.auxLevels!.vWindMps![0]!.values);
  expect(second.receipt.fields.filter(field => field.kind === 'aux-level')).toHaveLength(2 * configured.pressureLevels.length);
});

it.each([false, true])('normalizes geometric vertical velocity with same-level temperature and humidity configured=%s', async moist => {
  const configured = indexedSource({ ...INDEXED_PRODUCT, layers: [...INDEXED_PRODUCT.layers, 'cloud-cover-total'], upstream: { ...INDEXED_PRODUCT.upstream,
    parameters: { ...profile.upstream.parameters, DZDT: [2, 9, 'm/s'] },
    auxLevels: { omegaPaS: { variable: 'DZDT', unit: 'Pa/s', conversion: 'geometric-w-to-omega' },
      ...(moist ? { spfhKgKg: { variable: 'SPFH', unit: 'kg/kg' } } : {}) }
  } });
  const { fetchImpl, sample } = source(configured), original = sample.getMockImplementation()!;
  const pressure = configured.pressureLevels[0]!;
  sample.mockImplementation(async (...args) => {
    const result = await original(...args), { kind, variable, level } = args[0].receipt;
    const values = kind === 'temperature' ? [280, 280, 280, NaN, 280]
      : kind !== 'aux-level' ? undefined
        : variable === 'DZDT' ? [2, -2, 1, 2, NaN] : [level === `${pressure} mb` ? 0.02 : 0.005, NaN, -0.01, 0.02, 0.02];
    if (values) {
      result.values.set(values);
      result.missing.set(values.map(value => Number.isNaN(value) ? 1 : 0));
    }
    return result;
  });
  const result = await acquireIndexedGribFrame(configured, { cycle, hour: 1, activeIndices: Uint32Array.of(0, 1, 2, 3, 4), fetchImpl });
  const expected = (w: number, p: number, q = 0) => -w * 9.80665 * p * 100 / (280 * (287.05 * (1 - q) + 287.05 / 0.622 * q));
  const [first, second] = result.auxLevels!.omegaPaS!;
  expect(first!.values[0]).toBeCloseTo(expected(2, pressure, moist ? 0.02 : 0), 5);
  expect(second!.values[0]).toBeCloseTo(expected(2, configured.pressureLevels[1]!, moist ? 0.005 : 0), 5);
  expect(first!.values[1]).toBeCloseTo(expected(-2, pressure), 5);
  expect(first!.values[2]).toBeCloseTo(expected(1, pressure), 5);
  expect(first!.values[3]).toBeNaN();
  expect(first!.values[4]).toBeNaN();
  expect(first!.missing).toEqual(Uint8Array.of(0, 0, 0, 1, 1));
  const receipt = result.receipt.fields.find(field => field.key === `auxLevels.omegaPaS.${pressure}`)!;
  expect(receipt.normalization).toEqual({ units: 'Pa/s', scale: 1, conversion: 'geometric-w-to-omega', density: 'same-level-specific-humidity-or-dry' });
  const auxSpecs = indexedGribCurrentSpecs(configured, 1).filter(spec => spec.kind === 'aux-level');
  expect(result.receipt.fields.filter(field => field.kind === 'aux-level').map(field => field.key)).toEqual(auxSpecs.map(spec => spec.key));
  if (moist) {
    expect(auxSpecs[0]!.auxId).toBe('omegaPaS');
    expect(result.auxLevels!.spfhKgKg![0]!.values[0]).toBeCloseTo(0.02);
  }
});

it('refuses auxiliary units, unknown names, half vectors and unsupported conversions at configuration', () => {
  for (const upstream of [
    { auxSurface: { imaginary: { variable: 'TMP', level: '2 m above ground', unit: 'K' } } },
    { auxSurface: { mslpPa: { variable: 'TMP', level: 'mean sea level', unit: 'hPa' } } },
    { auxSurface: { u10mMps: { variable: 'TMP', level: '10 m above ground', unit: 'm/s' } } },
    { auxLevels: { rhPercent: { variable: 'TMP', unit: '%', conversion: 'geometric-w-to-omega' } } }
  ]) expect(() => indexedSource({ ...INDEXED_PRODUCT, upstream: { ...INDEXED_PRODUCT.upstream, ...upstream } })).toThrow();
});

it('rejects a job whose decoded working set cannot fit before fetching its field', async () => {
  const { fetchImpl, sample } = source();
  const session = await createIndexedGribAcquisitionSession(profile, { cycle, activeIndices: Uint32Array.of(0), fetchImpl, prefetchBytes: 1024 });
  await expect(session.acquire(1)).rejects.toThrow('byte budget');
  expect(sample).not.toHaveBeenCalled();
  expect(fetchImpl.mock.calls.every(([url]) => String(url).endsWith('.idx'))).toBe(true);
  await session.close();
});

it('reuses raw companion precision and immutable inventory/index state with identical frame outputs', async () => {
  const { fetchImpl, sample } = source();
  const options = { cycle, activeIndices: Uint32Array.of(0, 1), fetchImpl };
  const standalone1 = await acquireIndexedGribFrame(profile, { ...options, hour: 1 });
  const standalone2 = await acquireIndexedGribFrame(profile, { ...options, hour: 2 });
  sample.mockClear(); fetchImpl.mockClear();
  const session = temp.closeLater(await createIndexedGribAcquisitionSession(profile, options));
  options.activeIndices[0] = 100; // the session owns its validated snapshot
  const frame1 = await session.acquire(1);
  expect(withoutClock(frame1)).toEqual(withoutClock(standalone1));
  frame1.activeIndices[0] = 200;
  const prior = frame1.receipt.fields.find(field => field.key === 'precipitation')!;
  prior.asset.sha256 = 'caller-mutated';
  const frame2 = await session.acquire(2);
  expect(withoutClock(frame2)).toEqual(withoutClock(standalone2));
  expect(frame2.precipitationMmPerHour[0]).toBeCloseTo(0.001, 9);
  expect(frame2.missing.precipitation).toEqual(Uint8Array.of(0, 1));
  expect(sample).toHaveBeenCalledTimes(98);
  expect(session.stats.rawCompanionHits).toBe(3);
  expect(session.stats.peakPrefetchBytes).toBeLessThanOrEqual(128 * 1024 * 1024);
  expect(fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('.idx'))).toHaveLength(4);
  const companion = frame2.receipt.fields.find(field => field.key === 'precipitation' && field.role === 'companion')!;
  expect(companion.asset.sha256).not.toBe('caller-mutated');
  await session.close();
  await expect(session.acquire(3)).rejects.toThrow('closed');
});

it('shares discovery inventories with the acquired cycle', async () => {
  const { fetchImpl } = source();
  const session = temp.closeLater(await createIndexedGribAcquisitionSession(profile, { activeIndices: Uint32Array.of(0),
    now: new Date('2026-10-30T08:00:00Z'), fetchImpl }));
  expect(session.cycle).toBe(cycle);
  expect(fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('.idx'))).toHaveLength(48);
  await session.acquire(1);
  expect(fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('.idx'))).toHaveLength(48);
});

it('discovers sparse horizons with unselected companions and preserves the source interval transition', async () => {
  const configured = indexedSource({ ...INDEXED_PRODUCT, forecast: { ...INDEXED_PRODUCT.forecast,
    hours: [27, 123, 384], intervalChange: { fromHour: 123, hours: 3 } } });
  const { fetchImpl } = source(configured);
  const session = temp.closeLater(await createIndexedGribAcquisitionSession(configured, { activeIndices: Uint32Array.of(0),
    now: new Date('2026-10-30T08:00:00Z'), fetchImpl }));
  const indexes = fetchImpl.mock.calls.map(([url]) => String(url)).filter(url => url.endsWith('.idx'));
  expect(indexes).toHaveLength(8);
  expect(indexes.some(url => url.includes('.f026.'))).toBe(true);
  expect(indexes.some(url => url.includes('.f381.'))).toBe(true);
  expect(indexes.some(url => url.includes('.f122.'))).toBe(false);
  const hourly = await session.acquire(27), threeHourly = await session.acquire(384);
  expect(hourly.intervals.fluxWindow).toEqual({ start: validAt(cycle, 26), end: validAt(cycle, 27) });
  expect(threeHourly.intervals.fluxWindow).toEqual({ start: validAt(cycle, 381), end: validAt(cycle, 384) });
});

it('coalesces concurrent index loads and preserves stamp validation', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response('1:0:d=2026103000:TMP:850 mb:3 hour fcst:\n2:32:d=2026103000:DUMMY:surface:unused:'));
  const transport = new IndexedGribTransport({ fetchImpl });
  const [a, b] = await Promise.all([transport.index('https://example.test/a.idx', '2026103000'), transport.index('https://example.test/a.idx', '2026103000')]);
  expect(a).toBe(b); expect(fetchImpl).toHaveBeenCalledTimes(1);
  await expect(transport.index('https://example.test/a.idx', '2026103006')).rejects.toMatchObject({ code: 'source-conflict' });
});

it('closes an in-flight acquisition and refuses concurrent frame calls', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => await new Promise<Response>((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true })));
  const session = await createIndexedGribAcquisitionSession(profile, { cycle, activeIndices: Uint32Array.of(0), fetchImpl });
  const pending = session.acquire(3);
  const rejected = expect(pending).rejects.toThrow('closed');
  await expect(session.acquire(6)).rejects.toThrow('sequentially');
  await session.close(); await rejected;
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it('drains a sibling inventory request before returning an initial inventory failure', async () => {
  let observedAbort!: () => void, finish!: () => void, settled = false;
  const aborted = new Promise<void>(resolve => { observedAbort = resolve; });
  const cleanup = new Promise<void>(resolve => { finish = resolve; });
  const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
    if (!String(url).includes('pgrb2b.')) return new Response('', { status: 500 });
    return await new Promise<Response>((_resolve, reject) => init!.signal!.addEventListener('abort', () => {
      observedAbort();
      void cleanup.then(() => reject(init!.signal!.reason));
    }, { once: true }));
  });
  const session = await createIndexedGribAcquisitionSession(profile, { cycle, activeIndices: Uint32Array.of(0), fetchImpl, retry: { maxAttempts: 1 } });
  const work = session.acquire(3).catch(error => { settled = true; return error; });
  await aborted;
  expect(settled).toBe(false); finish();
  expect(await work).toMatchObject({ message: expect.stringContaining('HTTP 500') });
  await expect(session.acquire(6)).rejects.toThrow('closed');
  await session.close();
});

it('lazily precomputes Float64Array wind rotations once per session with exact gridVectorToEarth parity', async () => {
  const { nativeLongitudeOrigin: _origin, ...baseUpstream } = INDEXED_PRODUCT.upstream;
  const configured = indexedSource({
    ...INDEXED_PRODUCT,
    modelId: 'lambert-wind-test',
    grid: NORTHERN_LAMBERT,
    layers: [...INDEXED_PRODUCT.layers, 'wind-10m-u', 'bl-mean-wind-u'],
    capabilities: { ...INDEXED_PRODUCT.capabilities, maxVerticalLevels: 3 },
    upstream: {
      ...baseUpstream,
      products: { primary: 'primary' },
      surfaceProduct: 'primary',
      pressureLevelsHpa: { primary: [850, 700, 500] },
      parameters: { ...profile.upstream.parameters, UGRD: [2, 2, 'm/s'], VGRD: [2, 3, 'm/s'] },
      auxSurface: {
        u10mMps: { variable: 'UGRD', level: '10 m above ground', unit: 'm/s', surface: [103, 10] },
        v10mMps: { variable: 'VGRD', level: '10 m above ground', unit: 'm/s', surface: [103, 10] },
      },
      auxLevels: {
        uWindMps: { variable: 'UGRD', unit: 'm/s' },
        vWindMps: { variable: 'VGRD', unit: 'm/s' },
      },
    },
  });
  let relativeFlag = true;
  let vRelativeOverride: boolean | undefined;
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input), hour = Number(/\.f(\d{3})/.exec(url)![1]);
    const specs = indexedGribCurrentSpecs(configured, hour);
    if (url.endsWith('.idx')) {
      const lines = specs.map((spec, i) => `${i + 1}:${i * 32}:d=2026103000:${spec.variable}:${spec.level}:${spec.forecast}:`);
      lines.push(`${specs.length + 1}:${specs.length * 32}:d=2026103000:DUMMY:surface:unused:`);
      return new Response(lines.join('\n'));
    }
    const range = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('range')!)!;
    const bytes = new Uint8Array(32); bytes[0] = hour; bytes[1] = Number(range[1]) / 32;
    return new Response(bytes, { status: 206, headers: { 'content-range': `bytes ${range[1]}-${range[2]}/100000` } });
  });
  vi.spyOn(admission, 'inspectIndexedGribField').mockImplementation((_profile, _bytes, options) => {
    const { spec } = options, instant = spec.statistic === 'instant';
    const interval = instant
      ? { kind: 'instant', start: validAt(cycle, options.expectedEndHour), end: validAt(cycle, options.expectedEndHour) }
      : { kind: 'window', start: validAt(cycle, options.expectedStartHour), end: validAt(cycle, options.expectedEndHour), process: spec.statistic === 'mean' ? 0 : 1, missingCount: 0,
          ranges: [{ process: spec.statistic === 'mean' ? 0 : 1, incrementType: 2, rangeUnit: 1, rangeLength: options.expectedEndHour - options.expectedStartHour, incrementUnit: 255, increment: 0 }] };
    const isV = spec.variable === 'VGRD';
    const grid = {
      kind: 'lambert', gridKey: 'lambert-fixture', ni: NORTHERN_LAMBERT.width, nj: NORTHERN_LAMBERT.height,
      longitudeOfFirstGridPoint: 41.4, latitudeOfFirstGridPoint: 38.2,
      dxM: NORTHERN_LAMBERT.dxM, dyM: NORTHERN_LAMBERT.dyM,
      laD: NORTHERN_LAMBERT.latitudeOfOriginDeg, loV: NORTHERN_LAMBERT.centralMeridianDeg,
      latin1: NORTHERN_LAMBERT.standardParallel1Deg, latin2: NORTHERN_LAMBERT.standardParallel2Deg,
      iScansNegatively: false, jScansPositively: true, scanningMode: 64, projectionCentreFlag: 0,
      earthRadiusM: NORTHERN_LAMBERT.earthRadiusM, gridDefinitionTemplateNumber: 30,
      uvRelativeToGrid: isV && vRelativeOverride !== undefined ? vRelativeOverride : relativeFlag,
    };
    return { grid, packing: 3, packingError: 0, field: {}, receipt: {
      key: spec.key, kind: spec.kind, role: spec.role ?? 'current', variable: spec.variable, level: spec.level, forecastLabel: spec.forecast,
      interval, grid, identification: { year: 2026, month: 10, day: 30, hour: 0, minute: 0, second: 0 }, productMetadata: { typeOfGeneratingProcess: 2 }, unit: 'm/s',
    } } as unknown as admission.InspectedIndexedGribField;
  });
  vi.spyOn(IndexedGribFieldSampler.prototype, 'sample').mockImplementation(async (inspected, indices, destination, targetMissing) => {
    const { variable, key } = inspected.receipt;
    const base = variable === 'UGRD' ? 7.375 : variable === 'VGRD' ? -4.125 : 100;
    const levelOffset = key.includes('.700') ? 2.5 : key.includes('.500') ? -3.25 : 0;
    const values = Float64Array.from(indices, (_, i) => base + levelOffset + i * 0.5);
    const missing = new Uint8Array(indices.length);
    // One-sided missingness: UGRD is missing on cell 2 while VGRD stays valid and finite.
    if (indices.length > 2 && variable !== 'VGRD') missing[2] = 1;
    return compactIndexedGribSamples(values, missing, indices.length, destination, targetMissing);
  });

  const activeIndices = Uint32Array.of(0, 179, 5 * NORTHERN_LAMBERT.width + 40, 149 * NORTHERN_LAMBERT.width + 179);
  const gridToGeo = vi.spyOn(configured.geometry, 'gridToGeographic');
  const rotMetrics = vi.spyOn(configured.geometry, 'rotationAndMetrics');

  // 1. Rotated winds (uvRelativeToGrid = true): precomputed once across 4 wind pairs × 2 frames.
  const session = temp.closeLater(await createIndexedGribAcquisitionSession(configured, { cycle, activeIndices, fetchImpl }));
  const frame1 = await session.acquire(1);
  const frame2 = await session.acquire(2);
  expect(gridToGeo).toHaveBeenCalledTimes(activeIndices.length);
  expect(rotMetrics).toHaveBeenCalledTimes(activeIndices.length);

  // Verify exact bit-identical Float32 parity vs direct Float64 gridVectorToEarth on every cell & level.
  for (const frame of [frame1, frame2]) {
    const pairs = [
      { u: frame.auxSurface!.u10mMps!, v: frame.auxSurface!.v10mMps!, offset: 0 },
      { u: frame.auxLevels!.uWindMps![0]!, v: frame.auxLevels!.vWindMps![0]!, offset: 0 },
      { u: frame.auxLevels!.uWindMps![1]!, v: frame.auxLevels!.vWindMps![1]!, offset: 2.5 },
      { u: frame.auxLevels!.uWindMps![2]!, v: frame.auxLevels!.vWindMps![2]!, offset: -3.25 },
    ];
    for (const { u, v, offset } of pairs) {
      for (let i = 0; i < activeIndices.length; i++) {
        if (i === 2) {
          expect(u.missing[i]).toBe(1);
          expect(v.missing[i]).toBe(1);
          expect(u.values[i]).toBeNaN();
          expect(v.values[i]).toBeNaN();
          continue;
        }
        const idx = activeIndices[i]!;
        const pt = configured.geometry.gridToGeographic(idx % NORTHERN_LAMBERT.width, Math.floor(idx / NORTHERN_LAMBERT.width))!;
        const rot = configured.geometry.rotationAndMetrics(pt.lat, pt.lon)!;
        const expected = gridVectorToEarth(Math.fround(7.375 + offset + i * 0.5), Math.fround(-4.125 + offset + i * 0.5), rot);
        expect(Object.is(u.values[i], Math.fround(expected.east))).toBe(true);
        expect(Object.is(v.values[i], Math.fround(expected.north))).toBe(true);
      }
    }
  }

  // 2. Non-rotated winds (uvRelativeToGrid = false): 0 geometry/rotation calls, values stay unrotated, one-sided missingness still pairs.
  gridToGeo.mockClear(); rotMetrics.mockClear();
  relativeFlag = false;
  const unrotated = temp.closeLater(await createIndexedGribAcquisitionSession(configured, { cycle, activeIndices, fetchImpl }));
  const plain = await unrotated.acquire(1);
  expect(gridToGeo).not.toHaveBeenCalled();
  expect(rotMetrics).not.toHaveBeenCalled();
  expect(plain.auxSurface!.u10mMps!.values[0]).toBe(Math.fround(7.375));
  expect(plain.auxSurface!.v10mMps!.values[0]).toBe(Math.fround(-4.125));
  for (const pair of [
    { u: plain.auxSurface!.u10mMps!, v: plain.auxSurface!.v10mMps! },
    { u: plain.auxLevels!.uWindMps![0]!, v: plain.auxLevels!.vWindMps![0]! },
  ]) {
    expect(pair.u.missing[2]).toBe(1);
    expect(pair.v.missing[2]).toBe(1);
    expect(pair.u.values[2]).toBeNaN();
    expect(pair.v.values[2]).toBeNaN();
  }

  // 3. Per-pair uvRelativeToGrid mismatch still rejects.
  relativeFlag = true; vRelativeOverride = false;
  const mismatch = temp.closeLater(await createIndexedGribAcquisitionSession(configured, { cycle, activeIndices, fetchImpl }));
  await expect(mismatch.acquire(1)).rejects.toMatchObject({ code: 'source-conflict', message: 'Auxiliary wind component reference mismatch' });

  // 4. Unavailable rotation throws lazily when relative === true.
  vRelativeOverride = undefined;
  rotMetrics.mockReturnValueOnce(null);
  const badRot = temp.closeLater(await createIndexedGribAcquisitionSession(configured, { cycle, activeIndices, fetchImpl }));
  await expect(badRot.acquire(1)).rejects.toMatchObject({ code: 'unsupported-grid', message: 'Auxiliary wind rotation unavailable' });
});

it('accounts for Float64 wind rotation bytes per cell on rotated Lambert providers only', () => {
  const { nativeLongitudeOrigin: _origin, ...baseUpstream } = INDEXED_PRODUCT.upstream;
  const lambertBase = {
    ...INDEXED_PRODUCT,
    modelId: 'lambert-capacity-test',
    grid: NORTHERN_LAMBERT,
    capabilities: { ...INDEXED_PRODUCT.capabilities, maxVerticalLevels: 1 },
    upstream: {
      ...baseUpstream,
      products: { primary: 'primary' },
      surfaceProduct: 'primary',
      pressureLevelsHpa: { primary: [850] },
      parameters: { ...profile.upstream.parameters, UGRD: [2, 2, 'm/s'] as const, VGRD: [2, 3, 'm/s'] as const },
    },
  };
  const rotatedWithSurfaceWind = createIndexedGribProvider({
    ...lambertBase,
    layers: [...INDEXED_PRODUCT.layers, 'wind-10m-u'],
    upstream: {
      ...lambertBase.upstream,
      auxSurface: {
        u10mMps: { variable: 'UGRD', level: '10 m above ground', unit: 'm/s', surface: [103, 10] },
        v10mMps: { variable: 'VGRD', level: '10 m above ground', unit: 'm/s', surface: [103, 10] },
      },
    },
  });
  const rotatedWithLevelWind = createIndexedGribProvider({
    ...lambertBase,
    layers: [...INDEXED_PRODUCT.layers, 'bl-mean-wind-u'],
    upstream: {
      ...lambertBase.upstream,
      auxLevels: {
        uWindMps: { variable: 'UGRD', unit: 'm/s' },
        vWindMps: { variable: 'VGRD', unit: 'm/s' },
      },
    },
  });
  const windlessLambert = createIndexedGribProvider(lambertBase);
  const regularGfsWithWind = createIndexedGribProvider({
    ...INDEXED_PRODUCT,
    layers: [...INDEXED_PRODUCT.layers, 'wind-10m-u'],
    upstream: {
      ...INDEXED_PRODUCT.upstream,
      parameters: { ...profile.upstream.parameters, UGRD: [2, 2, 'm/s'], VGRD: [2, 3, 'm/s'] },
      auxSurface: {
        u10mMps: { variable: 'UGRD', level: '10 m above ground', unit: 'm/s', surface: [103, 10] },
        v10mMps: { variable: 'VGRD', level: '10 m above ground', unit: 'm/s', surface: [103, 10] },
      },
    },
  });
  expect(rotatedWithSurfaceWind.sourceMappingBytesPerCell).toBe(16);
  expect(rotatedWithLevelWind.sourceMappingBytesPerCell).toBe(16);
  expect(windlessLambert.sourceMappingBytesPerCell).toBe(0);
  expect(createIndexedGribProvider(INDEXED_PRODUCT).sourceMappingBytesPerCell).toBe(0);
  expect(regularGfsWithWind.sourceMappingBytesPerCell).toBe(0);
});
