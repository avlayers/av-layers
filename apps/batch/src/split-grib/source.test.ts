import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cp, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getProduct } from '@av/contracts/models';
import { describe, expect, it, vi } from 'vitest';
import { coverageIndices, setBit, sparseCoverageFromDense, STATUS_MASK, STATUS_VALID, type CoverageMask } from '@av/contracts';
import { deriveFrame, resolveProductFrameHours, validateNormalizedFrame } from '@av/forecast';
import { prepareShardedSamplePackLayout } from '@av/records/sample-pack';
import { SPLIT_PRODUCT } from '~tests/model-fixtures.js';
import { gribMessage, gribSection, gribSurface, gribTime, signed16, type GribField } from '~tests/sources-grib.js';
import { useTempDirs } from '~tests/temp-dirs.js';
import { laneBarrier } from '~tests/lane-barrier.js';
import { onFakeClock } from '~tests/fakeable-delay.js';
import { loadCoverage } from '../coverage.js';
import { assertForecastInputs } from '../capacity.js';
import { createNormalizedFrameTarget } from '../provider.js';
import { createSplitGribAcquisitionSession, recoverSplitGribFlux } from './acquire.js';
import { decodeSplitGribField, decodeSplitGribFieldAsync, j2kSamplingOptions, MAX_REGION_DECODE_POINTS } from './grib.js';
import { splitGribFieldUrl, verifySplitGribFieldMetadata } from './fields.js';
import { splitGribRunSentinelUrls } from './discover.js';
import { splitSource, type SplitSource } from './source.js';

vi.mock('node:timers/promises', async original => ({ ...await original(), setTimeout: (await import('~tests/fakeable-delay.js')).fakeableSetTimeout }));
// Two native cells sit on output cells 0 and 1 (70.5N, 23.5W and 23.4375W).
const product = { ...SPLIT_PRODUCT, upstream: { ...SPLIT_PRODUCT.upstream, nativeGrid: { ...splitSource(SPLIT_PRODUCT).upstream.nativeGrid!,
  pointCount: 2 } } as Record<string, unknown> };
const profile = splitSource(product), CYCLE = '2026-10-08T00:00:00Z';
const shortProfile = splitSource({ ...product, capabilities: { ...product.capabilities, maxVerticalLevels: 2 }, upstream: { ...product.upstream,
  modelLevels: [73, 74] } });
const temp = useTempDirs();
type SessionOptions = Partial<Parameters<typeof createSplitGribAcquisitionSession>[1]>;
async function open(source: SplitSource, options: SessionOptions = {}) {
  return temp.closeLater(await createSplitGribAcquisitionSession(source, { cycle: CYCLE, activeIndices: Uint32Array.of(0), cacheDir: await temp.dir(),
    ...options }));
}

function request(url: string): { field: string; level: number | null; hour: number } {
  const match = /\/p\/([^/]+)(?:\/lvt1\/\d+\/lv1\/(\d+))?\/r\/[^/]+\/s\/PT(\d{3})H00M\.grib2$/.exec(new URL(url).pathname);
  if (!match) throw new Error(`Unexpected native field URL ${url}`);
  return { field: match[1]!, level: match[2] === undefined ? null : Number(match[2]), hour: Number(match[3]) };
}
const requests = (urls: readonly string[], field: string, hour?: number) =>
  urls.filter(url => { const item = request(url); return item.field === field && (hour === undefined || item.hour === hour); });
const cachePath = (cacheDir: string, url: string) =>
  join(cacheDir, 'objects', `${createHash('sha256').update(url).digest('hex').slice(0, 16)}-${url.split('/').at(-1)}`);

type Surface = readonly [type: number, value: number | null];
interface IconField {
  param: readonly [number, number]; surface: Surface; second?: Surface; hour: number; value: number; template?: 0 | 8; start?: number; statistic?: number;
  centre?: number; coordinates?: number; allMissing?: boolean; overrides?: Readonly<Record<number, number>>; binaryScale?: number;
}
/** One field on the fixture's native mesh (template 3.101): constants use zero-bit CCSDS, `overrides` switches to 8-bit simple packing. */
function iconGrib(f: IconField): Uint8Array {
  const native = profile.upstream.nativeGrid!, points = native.pointCount, reference = new Date(CYCLE), template = f.template ?? 0;
  const coordinates = f.coordinates ?? 0, start = f.start ?? 0, simple = f.overrides !== undefined, binaryScale = f.binaryScale ?? 0;
  const s1 = gribSection(1, 21, [[5, 2, f.centre ?? 78], [7, 2, 255], [9, 1, 19], [10, 1, 1], [11, 1, 1], ...gribTime(12, reference), [20, 1, 1]]);
  const s3 = gribSection(3, 35, [[6, 4, points], [12, 2, 101], [14, 1, 6], [15, 2, Math.floor(native.number / 256)], [17, 1, native.number % 256], [18, 1, 1]]);
  s3.bytes.set(Buffer.from(native.uuid, 'hex'), 19);
  const statistical: GribField[] = template ? [...gribTime(34, new Date(reference.getTime() + f.hour * 3_600_000)), [41, 1, 1],
    [46, 1, f.statistic ?? 0], [47, 1, 2], [49, 4, (f.hour - start) * 60]] : [];
  const s4 = gribSection(4, (template ? 58 : 34) + 4 * coordinates, [[5, 2, coordinates], [7, 2, template], [9, 1, f.param[0]], [10, 1, f.param[1]], [11, 1, 2],
    [18, 4, (template ? start : f.hour) * 60], ...gribSurface(22, ...f.surface), ...gribSurface(28, ...(f.second ?? [255, null])), ...statistical]);
  const s5 = gribSection(5, simple ? 21 : 25, [[5, 4, f.allMissing ? 0 : points], [9, 2, simple ? 0 : 42], [15, 2, signed16(binaryScale)],
    [19, 1, simple ? 8 : 0], ...(simple ? [] : [[21, 1, 14], [22, 1, 32], [23, 2, 128]] as GribField[])]);
  s5.view.setFloat32(11, f.value);
  const s6 = gribSection(6, 6 + (f.allMissing ? Math.ceil(points / 8) : 0), [[5, 1, f.allMissing ? 0 : 255]]);
  const s7 = gribSection(7, 5 + (simple ? points : 0));
  for (const [index, value] of Object.entries(f.overrides ?? {})) s7.bytes[5 + Number(index)] = Math.round((value - f.value) / 2 ** binaryScale);
  return gribMessage([s1, s3, s4, s5, s6, s7]);
}

const SINGLE_LEVEL: Record<string, readonly [category: number, number: number, surface: Surface, template: 0 | 8, value: (hour: number) => number]> = {
  PS: [3, 0, [1, null], 0, () => 90000], T_2M: [0, 0, [103, 2], 0, hour => 295 + hour * 0.2], QV_2M: [1, 0, [103, 2], 0, () => 0.008],
  ASHFL_S: [0, 11, [1, null], 8, hour => -150 - hour * 10], ALHFL_S: [0, 10, [1, null], 8, hour => -60 - hour * 5]
};
/** The base ICON-EU fields served by `syntheticFetch`, or undefined for a 404. */
function baseField(field: string, hour: number, level: number | null, resetHours?: number): Uint8Array | undefined {
  if (field === 'CLAT' || field === 'CLON') return iconGrib({ param: [191, field === 'CLAT' ? 1 : 2], surface: [1, 0], hour: 0,
    value: field === 'CLAT' ? 70.5 : -23.5, ...(field === 'CLON' ? { overrides: { 1: -23.4375 }, binaryScale: -4 } : {}) });
  if (field === 'HSURF' || field === 'HHL') return iconGrib({ param: [3, 6], surface: field === 'HSURF' ? [1, null] : [150, level], second: [101, null],
    hour: 0, value: field === 'HSURF' ? 1000 : 1000 + (75 - level!) * 200 });
  if ((field === 'T' || field === 'P') && level !== null) return iconGrib({ param: [field === 'T' ? 0 : 3, 0], surface: [150, level], second: [150, level + 1],
    hour, value: field === 'T' ? 290 - (74 - level) * 1.5 + hour * 0.1 : 89000 - (74 - level) * 1500 });
  const single = SINGLE_LEVEL[field];
  if (!single) return undefined;
  const [category, number, surface, template, value] = single;
  return iconGrib({ param: [category, number], surface, template, hour, value: value(hour),
    start: resetHours === undefined ? 0 : Math.floor((hour - 1) / resetHours) * resetHours });
}
function syntheticFetch(requested: string[] = [], resetHours?: number): typeof fetch {
  return async input => {
    const url = String(input), { field, hour, level } = request(url);
    requested.push(url);
    const bytes = baseField(field, hour, level, resetHours);
    return bytes ? new Response(Buffer.from(bytes)) : new Response('not found', { status: 404 });
  };
}

it('preserves east/north 10m and model winds', async () => {
  const configured = splitSource({ ...product, layers: [...product.layers, 'cloud-cover-total', 'pbl-height-agl', 'wind-gust-10m', 'wind-10m-u', 'wind-10m-v'],
    capabilities: { ...product.capabilities, maxVerticalLevels: 2 },
    upstream: { ...product.upstream, modelLevels: [73, 74],
      auxSurface: { cloudTotalPct: { field: 'CLCT', kind: 'single-level', parameter: [6, 1], surface: [1, 0], unit: '%' },
        pblHeightM: { field: 'MH', kind: 'single-level', parameter: [19, 3], surface: [1, 0], unit: 'm' },
        gust10mMps: { field: 'VMAX_10M', kind: 'single-level', parameter: [2, 22], surface: [103, 10], statistic: 2, unit: 'm/s' },
        u10mMps: { field: 'U_10M', kind: 'single-level', parameter: [2, 2], surface: [103, 10], unit: 'm/s' },
        v10mMps: { field: 'V_10M', kind: 'single-level', parameter: [2, 3], surface: [103, 10], unit: 'm/s' } },
      auxLevels: {
        spfhKgKg: { field: 'QV', kind: 'model-level', parameter: [1, 0], surface: [150, null, 150], unit: 'kg/kg' },
        uWindMps: { field: 'U', kind: 'model-level', parameter: [2, 2], surface: [150, null, 150], unit: 'm/s' },
        vWindMps: { field: 'V', kind: 'model-level', parameter: [2, 3], surface: [150, null, 150], unit: 'm/s' }
      }
    } });
  const requested: string[] = [], baseFetch = syntheticFetch(requested);
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input), { field, hour, level } = request(url);
    if (!['QV', 'U', 'V', 'CLCT', 'MH', 'VMAX_10M', 'U_10M', 'V_10M'].includes(field)) return baseFetch(input, init);
    requested.push(url);
    const surface = level === null, gust = field === 'VMAX_10M', spec = configured.specs[field]!;
    const zonal = field === 'U' || field === 'U_10M', meridional = field === 'V' || field === 'V_10M';
    const missing = hour === 5 && (field === 'V_10M' || (field === 'V' && level === 74));
    const bytes = iconGrib({ coordinates: surface ? 0 : 6, template: gust ? 8 : 0, statistic: gust ? 2 : undefined, start: hour - 1, hour,
      param: [spec.parameterCategory, spec.parameterNumber], surface: [spec.firstFixedSurfaceType, surface ? spec.firstFixedSurfaceValue : level],
      ...(surface ? {} : { second: [150, level + 1] as const }),
      value: field === 'QV' ? 0.005 : zonal ? 5 : meridional ? -2 : field === 'MH' ? 400 : gust ? 9.5 : 75,
      allMissing: missing, ...(meridional && !missing ? { overrides: { 0: 4 } } : {}) });
    if (field === 'V_10M' && hour === 4) {
      const decoded = decodeSplitGribField(configured, bytes, Uint32Array.of(0, 1));
      expect(decoded.grid.kind).toBe('unstructured');
      expect([...decoded.values]).toEqual([4, -2]);
    }
    return new Response(Buffer.from(bytes));
  };
  const slot = createNormalizedFrameTarget(2, 2, true, false);
  const session = await open(configured, { activeIndices: Uint32Array.of(0, 1), fetchImpl });
  const first = await session.acquire(4, slot);
  expect(first.auxSurface!.cloudTotalPct!.values[0]).toBe(75);
  expect(first.auxSurface!.pblHeightM!.values[0]).toBe(400);
  expect(first.auxSurface!.gust10mMps!.values[0]).toBe(9.5);
  expect(first.auxLevels!.spfhKgKg![0]!.values[0]).toBeCloseTo(0.005);
  expect([...first.auxSurface!.u10mMps!.values]).toEqual([5, 5]);
  expect([...first.auxSurface!.v10mMps!.values]).toEqual([4, -2]);
  expect(first.auxLevels!.uWindMps!.map(field => [...field!.values])).toEqual([[5, 5], [5, 5]]);
  expect(first.auxLevels!.vWindMps!.map(field => [...field!.values])).toEqual([[4, -2], [4, -2]]);
  expect(first.auxLevels!.spfhKgKg![0]!.values.buffer).toBeInstanceOf(SharedArrayBuffer);
  validateNormalizedFrame(first, first.activeIndices, configured.grid, 2, ['usable-lift-msl', 'usable-lift-agl'], 'model-levels');
  const second = await session.acquire(5, slot);
  expect(second.auxLevels!.spfhKgKg![0]!.values).toBe(first.auxLevels!.spfhKgKg![0]!.values);
  expect(second.auxSurface!.cloudTotalPct!.values).toBe(first.auxSurface!.cloudTotalPct!.values);
  for (const field of [second.auxSurface!.u10mMps!, second.auxSurface!.v10mMps!, second.auxLevels!.uWindMps![0]!, second.auxLevels!.vWindMps![0]!]) {
    expect([...field.missing]).toEqual([1, 1]);
    expect([...field.values]).toEqual([NaN, NaN]);
  }
  expect([...second.auxLevels!.vWindMps![1]!.values]).toEqual([4, -2]);
});

it('recovers ICON precipitation intervals, retains raw companions and masks decreasing accumulations', async () => {
  const requested: string[] = [];
  const configured = splitSource({ ...product, layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate'],
    capabilities: { ...product.capabilities, maxVerticalLevels: 2 }, upstream: { ...product.upstream, modelLevels: [73, 74],
      fields: { ...(product.upstream.fields as object), precipitation: { field: 'TOT_PREC', kind: 'single-level', parameter: [1, 52], surface: [1, 0], statistic: 1 } }
    } });
  const baseFetch = syntheticFetch(requested);
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input), { field, hour } = request(url);
    if (field !== 'TOT_PREC') return baseFetch(input, init);
    requested.push(url);
    return new Response(Buffer.from(iconGrib({ template: 8, statistic: 1, param: [1, 52], surface: [1, 0], hour,
      value: hour === 1 ? 2 : hour === 2 ? 5 : 4 })));
  };
  expect(requests(splitGribRunSentinelUrls(configured, CYCLE), 'TOT_PREC')).toHaveLength(2);
  const session = await open(configured, { fetchImpl });
  const slot = createNormalizedFrameTarget(1, 2, true, true);
  const first = await session.acquire(1, slot);
  expect(first.precipitationMmPerHour![0]).toBe(2);
  expect(first.precipitationMmPerHour).toBe(slot.precipitationMmPerHour);
  first.precipitationMmPerHour![0] = 999;
  const second = await session.acquire(2, slot);
  expect(second.precipitationMmPerHour![0]).toBe(3);
  expect(second.intervals.precipitationWindow).toEqual({ start: '2026-10-08T01:00:00.000Z', end: '2026-10-08T02:00:00.000Z' });
  expect(second.intervals.precipitationSourceWindow!.start).toBe(CYCLE.replace('Z', '.000Z'));
  expect(requests(requested, 'TOT_PREC')).toHaveLength(2);
  validateNormalizedFrame(second, second.activeIndices, configured.grid, 2, configured.model.layers, 'model-levels');
  const third = await session.acquire(3, slot);
  expect(third.missing.precipitation![0]).toBe(1);
  expect(Number.isNaN(third.precipitationMmPerHour![0])).toBe(true);
  expect(() => splitSource({ ...product, layers: ['precip-rate'], upstream: { ...product.upstream,
    fields: { ...(product.upstream.fields as object), precipitation: undefined } } })).toThrow('accumulation descriptor');
});

describe('DWD ICON-EU native adapter', () => {
  it('derives ICON boundary-layer height only when a layer needs it, from model-level humidity and wind', () => {
    const icon = getProduct('icon')!, upstream = icon.upstream as { auxSurface: object; auxLevels: Record<string, object> };
    expect(splitSource(icon).upstream.derivedSurface).toEqual({ pblHeightM: 'bulk-richardson' });
    expect(splitSource({ ...icon, layers: ['usable-lift-msl', 'usable-lift-agl'] }).upstream.derivedSurface).toBeUndefined();
    const mh = (getProduct('icon-eu')!.upstream as { auxSurface: { pblHeightM: object } }).auxSurface.pblHeightM;
    expect(() => splitSource({ ...icon, upstream: { ...upstream, auxSurface: { ...upstream.auxSurface, pblHeightM: mh } } })).toThrow(/both a source field and derived/);
    const { spfhKgKg: _, ...withoutHumidity } = upstream.auxLevels;
    expect(() => splitSource({ ...icon, upstream: { ...upstream, auxLevels: withoutHumidity } })).toThrow(/requires model-level spfhKgKg/);
  });

  it('reads half-level w for convergence and requires it', () => {
    const icon = getProduct('icon-eu')!, configured = splitSource(icon);
    expect(configured.upstream.auxLevels!.omegaPaS).toMatchObject({ field: 'W', kind: 'half-level', conversion: 'geometric-w-to-omega' });
    // Object receipts carry each conversion, with or without a unit.
    expect(configured.specs.W!.normalization).toEqual({ units: 'Pa/s', scale: 1, conversion: 'geometric-w-to-omega' });
    expect(splitSource(getProduct('icon')!).specs.TD_2M!.normalization).toEqual({ conversion: 'dewpoint-to-specific-humidity' });
    expect(configured.specs.U!.normalization).toEqual({ units: 'm/s', scale: 1 });
    expect(configured.specs.T_2M!.normalization).toBeUndefined();
    expect(splitGribFieldUrl(configured, 'W', CYCLE, { hour: 6, level: 75 }))
      .toBe('https://opendata.dwd.de/weather/nwp/v1/m/icon-eu/p/W/lvt1/150/lv1/75/r/2026-10-08T00%3A00/s/PT006H00M.grib2');
    const { omegaPaS: _, ...withoutW } = configured.upstream.auxLevels!;
    const withLevels = (auxLevels: object) => () => splitSource({ ...icon, upstream: { ...icon.upstream, auxLevels } as Record<string, unknown> });
    expect(withLevels(withoutW)).toThrow(/convergence requires vertical motion/);
    expect(withLevels({ ...withoutW, spfhKgKg: { ...withoutW.spfhKgKg!, kind: 'half-level' } })).toThrow(/level kind/);
  });

  it('constructs canonical DWD Open Data URLs and sentinel probes', () => {
    const prefix = 'https://opendata.dwd.de/weather/nwp/v1/m/icon-eu/p/';
    expect(splitGribFieldUrl(profile, 'HSURF', CYCLE)).toBe(`${prefix}HSURF/r/2026-10-08T00%3A00/s/PT000H00M.grib2`);
    expect(splitGribFieldUrl(profile, 'HHL', CYCLE, { level: 75 })).toBe(`${prefix}HHL/lvt1/150/lv1/75/r/2026-10-08T00%3A00/s/PT000H00M.grib2`);
    expect(splitGribFieldUrl(profile, 'ASHFL_S', CYCLE, { hour: 6 })).toBe(`${prefix}ASHFL_S/r/2026-10-08T00%3A00/s/PT006H00M.grib2`);
    expect(splitGribFieldUrl(profile, 'T', CYCLE, { hour: 6, level: 74, baseUrl: 'http://mirror.test/dwd/' }))
      .toBe('http://mirror.test/dwd/T/lvt1/150/lv1/74/r/2026-10-08T00%3A00/s/PT006H00M.grib2');
    // Surface and auxiliary fields are probed at the first frame and the last.
    expect(splitGribRunSentinelUrls(profile, CYCLE)).toHaveLength(19);
  });

  it.each([
    ['multiple ranges', 41, 2], ['missing samples', 45, 1], ['different increment type', 47, 1], ['nonzero increment', 57, 1],
    ['unsupported increment unit', 53, 254], ['inconsistent start time', 21, 1], ['invalid end date', 36, 13],
    ['truncated coordinate values', 6, 1], ['wrong generating process', 11, 1]
  ] as const)('refuses statistical metadata with %s', (_label, byteOffset, value) => {
    const bytes = iconGrib({ template: 8, param: [0, 11], surface: [1, null], hour: 6, value: -100 });
    bytes[16 + 21 + 35 + byteOffset] = value;
    expect(() => decodeSplitGribField(profile, bytes, Uint32Array.of(0))).toThrow();
  });

  it('accepts the six coordinate values carried by DWD model-level fields', () => {
    const bytes = iconGrib({ coordinates: 6, param: [0, 0], surface: [150, 74], second: [150, 75], hour: 6, value: 290 });
    const decoded = decodeSplitGribField(profile, bytes, Uint32Array.of(0));
    verifySplitGribFieldMetadata(profile, decoded, 'T', CYCLE, { hour: 6, level: 74 });
    expect(decoded.product.coordinateValueCount).toBe(6);
    expect(decoded.values[0]).toBe(290);
  });

  it.each([[255, true], [101, true], [150, false]] as const)('matches half-level w with second surface %i: %s', (second, ok) => {
    const icon = getProduct('icon-eu')!;
    const withW = splitSource({ ...icon, upstream: { ...icon.upstream, nativeGrid: profile.upstream.nativeGrid } as Record<string, unknown> });
    const bytes = iconGrib({ param: [2, 9], surface: [150, 60], second: [second, null], hour: 6, value: 0.5 });
    const decoded = decodeSplitGribField(withW, bytes, Uint32Array.of(0));
    const verify = () => verifySplitGribFieldMetadata(withW, decoded, 'W', CYCLE, { hour: 6, level: 60 });
    if (ok) verify(); else expect(verify).toThrow(/parameter\/template mismatch/);
  });

  it('recovers configured flux signs and reset windows with matching frame provenance', async () => {
    const f1 = { values: new Float32Array([-80, 25, NaN]), missing: Uint8Array.of(0, 0, 1), product: {} as never };
    const r1 = recoverSplitGribFlux(profile, 'sensibleHeatFlux', f1, null, 1);
    expect(Array.from(r1.values.slice(0, 2))).toEqual([80, -25]);
    expect(Number.isNaN(r1.values[2]!)).toBe(true);
    expect(r1.missing).toEqual(Uint8Array.of(0, 0, 1));
    // At h=2, run-average 0..2h is -110 W/m² -> 2*(-110) - 1*(-80) = -140 downward = +140 upward W/m²
    const f2 = { values: new Float32Array([-110, 10, 0]), missing: Uint8Array.of(0, 0, 0), product: {} as never };
    const r2 = recoverSplitGribFlux(profile, 'sensibleHeatFlux', f2, f1, 2);
    expect(r2.values[0]).toBeCloseTo(140, 5);
    expect(r2.values[1]).toBeCloseTo(5, 5);
    expect(Number.isNaN(r2.values[2]!)).toBe(true);
    expect(r2.missing).toEqual(Uint8Array.of(0, 0, 1));
    const reset = splitSource({ ...profile.model, forecast: { ...profile.model.forecast, statisticsResetHours: 6 },
      upstream: { ...profile.upstream, fields: { ...profile.upstream.fields, sensibleHeatFlux: { ...profile.upstream.fields.sensibleHeatFlux, scale: 1 } } } });
    expect([...recoverSplitGribFlux(reset, 'sensibleHeatFlux', f1, null, 7).values.slice(0, 2)]).toEqual([-80, 25]);
    expect([...recoverSplitGribFlux(reset, 'sensibleHeatFlux', f2, f1, 8).values.slice(0, 2)]).toEqual([-140, -5]);
    const session = await open(reset, { fetchImpl: syntheticFetch([], 6) });
    for (const hour of [7, 8]) {
      const frame = await session.acquire(hour);
      expect(frame.intervals.fluxSourceWindow!.start).toBe('2026-10-08T06:00:00.000Z');
      expect(frame.intervals.usedCompanion).toBe(hour === 8);
      expect(frame.sensibleHeatFluxWm2[0]).toBe(hour === 7 ? -220 : -240);
    }
  });

  it('caches static HSURF/HHL across forecast hours, fetches T/P per hour, and fetches preceding-hour flux companions', async () => {
    const requestedUrls: string[] = [], cacheDir = await temp.dir(), active = Uint32Array.of(0, 1);
    const session = await open(profile, { activeIndices: active, cacheDir, fetchImpl: syntheticFetch(requestedUrls) });
    // Acquire hour 4 first (simulating first daylight hour of the run -> must fetch f003 flux companions)
    const frame4 = await session.acquire(4);
    const target = createNormalizedFrameTarget(active.length, profile.modelLevels.length, true, false);
    const direct = await session.acquire(4, target);
    for (const field of ['terrainM', 'surfacePressurePa', 'temp2mK', 'specificHumidity2mKgKg', 'sensibleHeatFluxWm2', 'latentHeatFluxWm2'] as const) {
      expect(direct[field]).toBe(target[field]); expect(direct[field]).toEqual(frame4[field]);
    }
    for (const field of ['hgtM', 'tempK', 'pressurePa'] as const) for (let i = 0; i < profile.modelLevels.length; i++) {
      expect(direct[field]![i]).toBe(target[field]![i]); expect(direct[field]![i]).toEqual(frame4[field]![i]);
    }
    expect(direct.missing).toEqual(frame4.missing);
    validateNormalizedFrame(frame4, active, profile.grid, profile.modelLevels.length, profile.model.layers);
    expect(frame4.precipitationMmPerHour).toBeUndefined();
    expect(frame4.pressureLevelsHpa).toBeUndefined();
    expect(frame4.pressurePa).toHaveLength(30);
    expect(frame4.hgtM[0]![0]).toBe(1100); // midpoint of HHL[74]=1200 and HHL[75]=1000
    expect(frame4.intervals.usedCompanion).toBe(true);
    // f004 ASHFL_S = -190, f003 ASHFL_S = -180 -> -(4*-190 - 3*-180) = -(-760 + 540) = +220 W/m²
    expect(frame4.sensibleHeatFluxWm2[0]).toBeCloseTo(220, 5);
    const staticRequests = (fluxHour: number) => {
      for (const field of ['CLAT', 'CLON', 'HSURF']) expect(requests(requestedUrls, field)).toHaveLength(1);
      expect(requests(requestedUrls, 'HHL')).toHaveLength(profile.halfLevels.length);
      expect(requests(requestedUrls, 'ASHFL_S', fluxHour)).toHaveLength(1);
    };
    staticRequests(3);
    // Hour 5 reuses static HSURF/HHL and the f004 flux companions from memory, but fetches f005 T and P model levels.
    const frame5 = await session.acquire(5);
    staticRequests(4);
    expect(frame5.tempK[0]![0]).toBeCloseTo(290.5, 4);
    expect(frame4.tempK[0]![0]).toBeCloseTo(290.4, 4);
    // Discard disk flux objects, then jump to an earlier frame. Older decoded pairs
    // must have been released; the last completed pair alone remains reusable.
    for (const field of ['ASHFL_S', 'ALHFL_S']) for (const hour of [3, 4, 5]) await rm(cachePath(cacheDir, splitGribFieldUrl(profile, field, CYCLE, { hour })));
    await session.acquire(4);
    expect(requests(requestedUrls, 'ASHFL_S', 3)).toHaveLength(2);
    expect(requests(requestedUrls, 'ASHFL_S', 4)).toHaveLength(2);
    // Derive the lift-only ICON-EU frame and verify per-column pressure screening works
    const maskBytes = Math.ceil((profile.grid.width * profile.grid.height) / 8);
    const mask: CoverageMask = { grid: profile.grid, bounds: profile.model.bounds, output: new Uint8Array(maskBytes), halo: new Uint8Array(maskBytes),
      tiles: Uint8Array.of(1), maxZoom: 0 };
    setBit(mask.output, 0);
    setBit(mask.halo, 1);
    const fields = deriveFrame(frame4, mask, { layers: profile.model.layers, daylightOnly: false });
    expect(fields['precip-rate']).toBeUndefined();
    expect(fields['usable-lift-msl']!.flags[0] & STATUS_MASK).toBe(STATUS_VALID);
    expect(fields['usable-lift-agl']!.flags[0] & STATUS_MASK).toBe(STATUS_VALID);
  });

  it.each(['decode', 'metadata'])('replaces cached objects that fail %s validation', async kind => {
    const good = syntheticFetch(), cacheDir = await temp.dir();
    const invalid = kind === 'decode' ? Uint8Array.of(1, 2, 3)
      : iconGrib({ centre: 79, param: [3, 6], surface: [1, null], second: [101, null], hour: 0, value: 1000 });
    let attempts = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      if (request(String(input)).field === 'HSURF') attempts++;
      return good(input, init);
    };
    const first = await open(shortProfile, { cacheDir, fetchImpl });
    await first.acquire(4);
    expect(attempts).toBe(1);
    expect(first.stats.retries).toBe(0);
    await first.close();
    await writeFile(cachePath(cacheDir, splitGribFieldUrl(shortProfile, 'HSURF', CYCLE)), invalid);
    const second = await open(shortProfile, { cacheDir, fetchImpl });
    await second.acquire(5);
    expect(attempts).toBe(2);
    expect(second.stats.cacheHits).toBeGreaterThan(0);
  });

  // The validators let `primary()` keep the bad body; a reread that reused it would send no second request.
  const undecodable = () => new Response('invalid GRIB', { headers: { etag: '"bad"', 'content-length': '12' } });
  it('reads a body that fails GRIB validation once more from the start', async () => {
    const good = syntheticFetch(), cacheDir = await temp.dir(), seen: Headers[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      if (!hsurf(String(input))) return good(input, init);
      seen.push(new Headers(init!.headers));
      return seen.length === 1 ? undecodable() : good(input, init);
    };
    const session = await open(shortProfile, { cacheDir, fetchImpl });
    expect((await session.acquire(4)).terrainM[0]).toBe(1000);
    expect(seen.map(headers => headers.has('range'))).toEqual([false, false]);
  });

  it('fails a body that fails GRIB validation twice with its URL and caches nothing', async () => {
    const cacheDir = await temp.dir(), fetchImpl = vi.fn<typeof fetch>(async () => undecodable());
    const session = await open(shortProfile, { cacheDir, fetchImpl });
    await expect(session.acquire(4)).rejects.toThrow(/^Split GRIB object https:\/\/\S+ did not decode \(.*misaligned.*\); nor did its second read: /);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(await readdir(cacheDir)).toEqual([]);
  });

  it('names both failures when the second read of an undecodable body fails', async () => {
    const good = syntheticFetch();
    let reads = 0;
    const fetchImpl: typeof fetch = async (input, init) => !hsurf(String(input)) ? good(input, init)
      : reads++ ? new Response('gone', { status: 404 }) : undecodable();
    const session = await open(shortProfile, { fetchImpl });
    await expect(session.acquire(4)).rejects.toThrow(/did not decode \(.*misaligned.*\); its second read failed: .*HTTP 404/);
  });

  const quick = { stallMs: 200, timeoutMs: 10_000, deadlineMs: 20_000, initialConnectDeadlineMs: 20_000, backoffMs: 1, connectRetryMs: 1 };
  it('shares its attempts across a transient HTTP error and an interrupted body', async () => {
    const fetchImpl = vi.fn(syntheticFetch()).mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('connection reset')); } })));
    const session = await open(shortProfile, { fetchImpl, transferTiming: quick });
    await session.acquire(4);
    expect(session.stats.retries).toBe(2);
    expect(fetchImpl.mock.calls.slice(0, 3).map(([url]) => url)).toEqual(Array(3).fill(fetchImpl.mock.calls[0][0]));
  });

  it('waits as long as a busy server asks', async () => {
    const good = syntheticFetch(), asked: number[] = [];
    const fetchImpl: typeof fetch = async (input, init) => hsurf(String(input)) && asked.push(Date.now()) === 1
      ? new Response('busy', { status: 503, headers: { 'retry-after': '30' } }) : good(input, init);
    const session = await open(shortProfile, { fetchImpl });
    await onFakeClock(() => session.acquire(4));
    expect(asked[1]! - asked[0]!).toBeGreaterThanOrEqual(30_000);
  });

  /** Like fetch, a body that sends its bytes in `parts` chunks `gapMs` apart (or goes silent after one when `stall`) and errors on abort. */
  function trickle(bytes: Uint8Array, parts: number, gapMs: number, signal: AbortSignal, stall = false): Response {
    const size = Math.ceil(bytes.byteLength / parts);
    let sent = 0;
    return new Response(new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (sent) await new Promise<void>((accept, reject) => {
          signal.throwIfAborted();
          const abort = () => { clearTimeout(timer); reject(signal.reason); };
          const timer = stall ? undefined : setTimeout(() => { signal.removeEventListener('abort', abort); accept(); }, gapMs);
          signal.addEventListener('abort', abort, { once: true });
        });
        controller.enqueue(bytes.subarray(sent, sent + size));
        sent += size;
        if (sent >= bytes.byteLength) controller.close();
      }
    }));
  }
  const hsurf = (url: string) => request(url).field === 'HSURF';

  it('keeps a slow read that is still sending bytes and retries one that stalls', async () => {
    const good = syntheticFetch();
    let stalls = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      if (!hsurf(url)) return good(input, init);
      const bytes = new Uint8Array(await (await good(input, init)).arrayBuffer());
      // 60 gaps of 5 ms outlast the 200 ms stall limit in total but stay far below it between chunks.
      return trickle(bytes, 61, 5, init!.signal!, stalls++ === 0);
    };
    const session = await open(shortProfile, { fetchImpl, transferTiming: quick });
    await session.acquire(4);
    expect(stalls).toBe(2);
    expect(session.stats.retries).toBe(1);
  });

  /** HSURF's object; the first try sends `cut` of its bytes under `headers` and then resets, later tries go to `retry`. */
  function interruptedFetch(headers: Record<string, string>, retry: (bytes: Uint8Array<ArrayBuffer>, init: RequestInit) => Response | Promise<Response>, cut = 0.5) {
    const good = syntheticFetch(), seen: Headers[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      if (!hsurf(String(input))) return good(input, init);
      const bytes = new Uint8Array(await (await good(input, init)).arrayBuffer());
      seen.push(new Headers(init!.headers));
      if (seen.length > 1) return retry(bytes, init!);
      const sent = Math.floor(bytes.byteLength * cut);
      let pulls = 0;
      return new Response(new ReadableStream<Uint8Array>({ pull(controller) {
        if (pulls++) controller.error(new TypeError('connection reset')); else controller.enqueue(bytes.slice(0, sent));
      } }), { headers: { 'content-length': String(bytes.byteLength), ...headers } });
    };
    return { fetchImpl, seen };
  }
  const ranged = (bytes: Uint8Array<ArrayBuffer>, init: RequestInit, start = Number(/^bytes=(\d+)-$/.exec(new Headers(init.headers).get('range')!)![1])) =>
    new Response(bytes.slice(start), { status: 206, headers: { 'content-range': `bytes ${start}-${bytes.byteLength - 1}/${bytes.byteLength}`, 'content-length': String(bytes.byteLength - start) } });

  it('resumes an interrupted read from the bytes it already has', async () => {
    const { fetchImpl, seen } = interruptedFetch({ etag: '"a1"' }, ranged);
    const session = await open(shortProfile, { fetchImpl, transferTiming: quick });
    await session.acquire(4);
    expect(seen[0]!.has('range')).toBe(false);
    expect(seen[1]!.get('range')).toMatch(/^bytes=[1-9]\d*-$/);
    expect(seen[1]!.get('if-range')).toBe('"a1"');
    expect(session.stats).toMatchObject({ retries: 1, resumes: 1 });
  });

  it('falls back to Last-Modified and restarts when the server sends the whole object', async () => {
    const date = 'Wed, 10 Dec 2026 03:00:00 GMT';
    const { fetchImpl, seen } = interruptedFetch({ etag: 'W/"weak"', 'last-modified': date }, bytes => new Response(bytes));
    const session = await open(shortProfile, { fetchImpl, transferTiming: quick });
    await session.acquire(4);
    expect(seen[1]!.get('if-range')).toBe(date);
    expect(session.stats).toMatchObject({ retries: 1, resumes: 0 });
  });

  it('keeps its bytes through a busy answer and a range that ends short', async () => {
    let tries = 0;
    const { fetchImpl, seen } = interruptedFetch({ etag: '"a1"' }, (bytes, init) => {
      if (++tries === 1) return new Response('busy', { status: 503 });
      const response = ranged(bytes, init);
      // The first ranged answer closes cleanly ten bytes early; the next asks for only those ten.
      return tries === 2 ? new Response(bytes.slice(Number(/\d+/.exec(new Headers(init.headers).get('range')!)![0]), -10), { status: 206, headers: response.headers }) : response;
    });
    const session = await open(shortProfile, { fetchImpl, transferTiming: quick });
    await session.acquire(4);
    const starts = seen.map(headers => Number(/\d+/.exec(headers.get('range') ?? '0')![0]));
    expect(starts[1]).toBeGreaterThan(0);
    expect(starts[2]).toBe(starts[1]);
    expect(starts[3]).toBeGreaterThan(starts[2]!);
    expect(session.stats).toMatchObject({ retries: 3, resumes: 2 });
  });

  it.each([
    ['a mismatched range', (bytes: Uint8Array<ArrayBuffer>) => new Response(bytes.slice(1), { status: 206, headers: { 'content-range': `bytes 1-${bytes.byteLength - 1}/${bytes.byteLength}` } })],
    ['a refused range', () => new Response(null, { status: 416 })]
  ])('drops the kept bytes after %s and asks for the whole object', async (_, refuse) => {
    let tries = 0;
    const { fetchImpl, seen } = interruptedFetch({ etag: '"a1"' }, bytes => ++tries === 1 ? refuse(bytes) : new Response(bytes));
    const session = await open(shortProfile, { fetchImpl, transferTiming: quick });
    await session.acquire(4);
    expect(seen.map(headers => headers.get('range'))).toEqual([null, expect.stringMatching(/^bytes=/), null]);
    expect(session.stats).toMatchObject({ retries: 2, resumes: 0 });
  });

  it('restarts when a range answer names a different Last-Modified', async () => {
    let tries = 0;
    const { fetchImpl, seen } = interruptedFetch({ 'last-modified': 'Wed, 10 Dec 2026 03:00:00 GMT' }, (bytes, init) => {
      if (++tries > 1) return new Response(bytes);
      const response = ranged(bytes, init);
      response.headers.set('last-modified', 'Wed, 10 Dec 2026 04:00:00 GMT');
      return response;
    });
    const session = await open(shortProfile, { fetchImpl, transferTiming: quick });
    await session.acquire(4);
    expect(seen.map(headers => headers.get('range'))).toEqual([null, expect.stringMatching(/^bytes=/), null]);
    expect(session.stats).toMatchObject({ retries: 2, resumes: 0 });
  });

  it('does not ask for a range without a validator or a length', async () => {
    const { fetchImpl, seen } = interruptedFetch({}, bytes => new Response(bytes));
    const session = await open(shortProfile, { fetchImpl, transferTiming: quick });
    await session.acquire(4);
    expect(seen.map(headers => headers.get('range'))).toEqual([null, null]);
  });

  it('names the object after five failed tries', async () => {
    const good = syntheticFetch();
    let tries = 0;
    const fetchImpl: typeof fetch = async (input, init) => hsurf(String(input)) ? (tries++, new Response('busy', { status: 503 })) : good(input, init);
    const session = await open(shortProfile, { fetchImpl, transferTiming: quick });
    await expect(session.acquire(4)).rejects.toThrow(/Split GRIB object https:\/\/\S+HSURF\S+ failed after 5 tries: Error: HTTP 503/);
    expect(tries).toBe(5);
  });

  it('reports the socket cause of a network failure', async () => {
    const good = syntheticFetch();
    const reset = () => new TypeError('fetch failed', { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) });
    const fetchImpl: typeof fetch = async (input, init) => { if (hsurf(String(input))) throw reset(); return good(input, init); };
    const session = await open(shortProfile, { fetchImpl, transferTiming: quick });
    await expect(session.acquire(4)).rejects.toThrow(/failed after 5 tries: .*cause Error: other side closed \(UND_ERR_SOCKET\)/);
  });

  const refused = () => new TypeError('fetch failed', { cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) });
  it('keeps asking past five tries while the host cannot be reached', async () => {
    const good = syntheticFetch();
    let tries = 0;
    // Odd tries fail like Node's dual-stack connect: an AggregateError of one failure per address.
    const dualStack = () => new TypeError('fetch failed', { cause: new AggregateError([Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' })]) });
    const fetchImpl: typeof fetch = async (input, init) => { if (hsurf(String(input)) && ++tries <= 7) throw tries % 2 ? dualStack() : refused(); return good(input, init); };
    const session = await open(shortProfile, { fetchImpl, transferTiming: quick });
    await session.acquire(4);
    expect(tries).toBe(8);
    expect(session.stats.connectWaits).toBe(7);
  });

  it('stops waiting for an unreachable host at the object deadline', async () => {
    const good = syntheticFetch();
    const fetchImpl: typeof fetch = async (input, init) => { if (hsurf(String(input))) throw refused(); return good(input, init); };
    const session = await open(shortProfile, { fetchImpl, transferTiming: { ...quick, deadlineMs: 100, connectRetryMs: 10 } });
    await expect(session.acquire(4)).rejects.toThrow(/HSURF\S+ passed its 0.1 s deadline after \d+ tries .*last failure: .*UND_ERR_CONNECT_TIMEOUT/);
  });

  it('fails fast when a session has never connected and succeeds when retried on a fresh session', async () => {
    let tries = 0;
    const timing = { ...quick, deadlineMs: 10_000, initialConnectDeadlineMs: 80, connectRetryMs: 35 };
    const unreachable: typeof fetch = async () => { tries++; throw refused(); };
    const started = performance.now();
    const first = await open(shortProfile, { fetchImpl: unreachable, transferTiming: timing });
    await expect(first.acquire(4)).rejects.toThrow(/CLAT\S+ made no connection within 0\.08 s after \d+ tries .*last failure: .*UND_ERR_CONNECT_TIMEOUT/);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(tries).toBeGreaterThanOrEqual(2);
    expect(tries).toBeLessThanOrEqual(3);

    const retried = await open(shortProfile, { fetchImpl: syntheticFetch(), transferTiming: timing });
    const frame = await retried.acquire(4);
    expect(frame.hour).toBe(4);
    expect(retried.stats.connectWaits).toBe(0);
  });

  it('does not abort a slow first object once the primary host has responded', async () => {
    const good = syntheticFetch();
    const clat = (url: string) => request(url).field === 'CLAT';
    const fetchImpl: typeof fetch = async (input, init) => {
      if (!clat(String(input))) return good(input, init);
      const bytes = new Uint8Array(await (await good(input, init)).arrayBuffer());
      return trickle(bytes, 12, 8, init!.signal!);
    };
    const session = await open(shortProfile, { fetchImpl, transferTiming: { ...quick, stallMs: 200, timeoutMs: 10_000, deadlineMs: 10_000, initialConnectDeadlineMs: 30, connectRetryMs: 10 } });
    const frame = await session.acquire(4);
    expect(frame.hour).toBe(4);
  });

  it('gives up on an object once all its tries pass the object deadline', async () => {
    const good = syntheticFetch();
    let tries = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      if (!hsurf(String(input))) return good(input, init);
      tries++;
      return trickle(new Uint8Array(await (await good(input, init)).arrayBuffer()), 1000, 5, init!.signal!);
    };
    const session = await open(shortProfile, { fetchImpl, transferTiming: { stallMs: 200, timeoutMs: 40, deadlineMs: 100, initialConnectDeadlineMs: 100, backoffMs: 1, connectRetryMs: 1 } });
    const failure = await session.acquire(4).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    // The deadline can expire during backoff or during the next transfer.
    const counts = /HSURF\S+ passed its 0\.1 s deadline after (\d+) tries \((\d+) failed, ([01]) cut off\); last failure: TimeoutError: Read of \S+ exceeded 0\.04 s/.exec(String(failure));
    expect(counts, String(failure)).not.toBeNull();
    expect(Number(counts![1])).toBe(tries);
    expect(Number(counts![2]) + Number(counts![3])).toBe(tries);
    expect(tries).toBeGreaterThanOrEqual(2);
    expect(tries).toBeLessThan(5);
  });

  it('fails a permanent HTTP status once and preserves an unrelated cache filesystem error', async () => {
    const cacheDir = await temp.dir(), fetchImpl = vi.fn<typeof fetch>(async () => new Response('missing', { status: 404 }));
    await expect((await open(shortProfile, { cacheDir, fetchImpl })).acquire(4)).rejects.toThrow('HTTP 404');
    expect(fetchImpl).toHaveBeenCalledOnce();
    await writeFile(join(cacheDir, 'objects'), 'unexpected cache file');
    await expect((await open(shortProfile, { cacheDir, fetchImpl })).acquire(4)).rejects.toMatchObject({ code: 'ENOTDIR' });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(readFileSync(join(cacheDir, 'objects'), 'utf8')).toBe('unexpected cache file');
  });

  it('shares one concurrency bound across surface, temperature and pressure downloads', async () => {
    const good = syntheticFetch();
    let active = 0, peak = 0, release = () => {}, reachedLimit = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const occupied = new Promise<void>(resolve => { reachedLimit = resolve; });
    const fetchImpl: typeof fetch = async (input, init) => {
      peak = Math.max(peak, ++active);
      try {
        if (request(String(input)).hour > 0) {
          if (active === 2) reachedLimit();
          await gate;
        }
        return await good(input, init);
      } finally { active--; }
    };
    const options = { cycle: CYCLE, activeIndices: Uint32Array.of(0), cacheDir: await temp.dir(), fetchImpl, concurrency: 2 };
    const session = await open(shortProfile, options), frame = session.acquire(4);
    await expect(session.acquire(5)).rejects.toThrow('active frame');
    await occupied;
    expect(active).toBe(2);
    release();
    await frame;
    expect(peak).toBe(2);
    expect(active).toBe(0);
    await session.close();
    for (const concurrency of [0, 1.5, 9, NaN]) {
      await expect(createSplitGribAcquisitionSession(shortProfile, { ...options, concurrency })).rejects.toThrow('concurrency');
    }
  });

  it('rejects unconfigured output hours before fetching or caching any objects', async () => {
    const cacheDir = await temp.dir(), fetchImpl = vi.fn<typeof fetch>(async () => { throw new Error('Unexpected download'); });
    const session = await open(profile, { cacheDir, fetchImpl });
    for (const hour of [0, -1, 1.5, NaN, Infinity, profile.model.frameHours.at(-1)! + 1]) {
      await expect(session.acquire(hour)).rejects.toThrow('Unsupported Split GRIB forecast hour');
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await readdir(cacheDir)).toEqual([]);
  });

  it('rejects invalid active indices before run discovery', async () => {
    const cacheDir = await temp.dir(), fetchImpl = vi.fn<typeof fetch>(async () => { throw new Error('Unexpected discovery'); });
    const grid = profile.grid.width * profile.grid.height;
    for (const activeIndices of [new Uint32Array(), Uint32Array.of(grid), Uint32Array.of(0, 0), [0] as unknown as Uint32Array]) {
      await expect(createSplitGribAcquisitionSession(profile, { activeIndices, cacheDir, fetchImpl })).rejects.toThrow(/activeIndices|active index/);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('pins requested cells and isolates returned frame geometry from caller mutations', async () => {
    const requested: string[] = [], baseFetch = syntheticFetch(requested);
    const fetchImpl: typeof fetch = async (input, init) => {
      const { field, hour } = request(String(input));
      return field !== 'T_2M' ? baseFetch(input, init)
        : new Response(Buffer.from(iconGrib({ param: [0, 0], surface: [103, 2], hour, value: 280, overrides: { 0: 300 } })));
    };
    const activeIndices = Uint32Array.of(0), session = await open(profile, { activeIndices, fetchImpl });
    const first = await session.acquire(4);
    expect(first.temp2mK[0]).toBe(300);
    activeIndices[0] = 1;
    first.activeIndices[0] = 2;
    first.terrainM[0] = -999;
    first.hgtM[0][0] = -888;
    first.hgtM[1] = Float32Array.of(-777);
    first.missing.terrain[0] = 1;
    first.missing.hgt[0][0] = 1;
    first.missing.hgt[1] = Uint8Array.of(1);
    const second = await session.acquire(5);
    expect([...second.activeIndices]).toEqual([0]);
    expect(second.temp2mK[0]).toBe(300);
    expect(second.terrainM[0]).toBe(1000);
    expect(second.hgtM[0][0]).toBe(1100);
    expect(second.hgtM[1][0]).toBe(1300);
    expect(second.missing.terrain[0]).toBe(0);
    expect(second.missing.hgt.slice(0, 2).map(level => level[0])).toEqual([0, 0]);
    expect(requests(requested, 'HSURF')).toHaveLength(1);
    expect(requests(requested, 'HHL')).toHaveLength(profile.halfLevels.length);
  });

  it('keeps closed sessions closed without starting new downloads', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => { throw new Error('Unexpected download'); });
    const session = await open(profile, { fetchImpl });
    await session.close();
    await session.close();
    await expect(session.acquire(4)).rejects.toThrow('session is closed');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(['close', 'external abort'])('drains an active download after %s before close resolves', async mode => {
    const controller = new AbortController(), reason = mode === 'close' ? 'session is closed' : 'Cancelled externally', cacheDir = await temp.dir();
    let started = () => {}, aborted = () => {}, release = () => {};
    const fetching = new Promise<void>(resolve => { started = resolve; });
    const cancelled = new Promise<void>(resolve => { aborted = resolve; });
    const drain = new Promise<void>(resolve => { release = resolve; });
    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
      const signal = init!.signal!;
      started();
      await new Promise<void>(resolve => signal.addEventListener('abort', () => { aborted(); resolve(); }, { once: true }));
      await drain;
      signal.throwIfAborted();
      throw new Error('Expected cancellation');
    });
    const session = await open(profile, { cacheDir, fetchImpl, signal: controller.signal });
    const acquisition = expect(session.acquire(4)).rejects.toThrow(reason);
    await fetching;
    let closed = false;
    if (mode === 'external abort') controller.abort(new Error(reason));
    const closing = session.close().then(() => { closed = true; });
    await cancelled;
    expect(closed).toBe(false);
    await expect(session.acquire(5)).rejects.toThrow(reason);
    release();
    await Promise.all([closing, acquisition]);
    expect(closed).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await readdir(cacheDir)).toEqual([]);
  });

  it('rejects and cancels an oversized download before caching it', async () => {
    const cancel = vi.fn(), cacheDir = await temp.dir();
    const body = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); }, cancel });
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(body));
    await expect((await open(profile, { cacheDir, fetchImpl })).acquire(4)).rejects.toThrow('byte length');
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
    expect(await readdir(cacheDir)).toEqual([]);
  });

  it('loads the bundled icon-eu-land-v1 coverage mask, passes build admission, and filters dark regional hours before acquisition', async () => {
    const mask = await loadCoverage(profile.model), indices = coverageIndices(mask);
    const sparse = sparseCoverageFromDense({ width: mask.grid.width, height: mask.grid.height, wrapLongitude: mask.grid.wrapLongitude, gridHash: 'a'.repeat(64),
      output: mask.output, halo: mask.halo });
    expect([indices.output.length, indices.active.length, prepareShardedSamplePackLayout(mask.grid, sparse.blockIds, 1).storedCells]).toEqual([399913,
      409684, 528650]);
    const regionalProduct = { ...profile.model, capabilities: { ...profile.model.capabilities, daylightFrames: 'regional-daylight' as const } };
    // Night hours over Europe (00..01 UTC and 19..24 UTC in October) are omitted before acquisition
    expect(resolveProductFrameHours(regionalProduct, mask, CYCLE, { outputIndices: indices.output })).toEqual(Array.from({ length: 18 }, (_, i) => i + 2));
    expect(() => assertForecastInputs(mask, regionalProduct)).not.toThrow();
  });
});

describe('ECCC HRDPS rotated-latlon isobaric adapter', () => {
  const hrdpsGrid = { kind: 'rotated-latlon' as const, width: 2, height: 2, earthRadiusM: 6371229, lon0: -14.82122, lat0: -12.302501, dx: 0.0225, dy: 0.0225,
    southPoleLatDeg: -36.08852, southPoleLonDeg: -114.694858, wrapLongitude: false as const };
  const hrdpsProduct = {
    ...SPLIT_PRODUCT, modelId: 'hrdps', label: 'ECCC HRDPS Continental 2.5 km', grid: hrdpsGrid,
    layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate', 'cloud-cover-total', 'cape-jkg', 'wind-10m-u', 'wind-10m-v', 'bl-mean-wind-u', 'bl-mean-wind-v'] as const,
    capabilities: { ...SPLIT_PRODUCT.capabilities, verticalCoordinate: 'isobaric' as const, maxVerticalLevels: 2 },
    forecast: { ...SPLIT_PRODUCT.forecast, cycleHoursUtc: [0, 6, 12, 18], hours: [1, 2], statisticsResetHours: 1 },
    upstream: {
      protocol: 'split-grib2', provider: 'ECCC', centre: 54,
      urlTemplate: 'https://dd.weather.gc.ca/{date}/WXO-DD/model_hrdps/continental/2.5km/{cycleHour}/{forecastHour}/{date}T{cycleHour}Z_MSC_HRDPS_{field}{levelPath}_RLatLon0.0225_PT{forecastHour}H.grib2',
      pressureLevelsHpa: [1000, 850], discoveryLagHours: 3, discoveryCandidates: 4,
      auxSurface: {
        cloudTotalPct: { field: 'TCDC_Sfc', kind: 'single-level', parameter: [6, 1], surface: [1], unit: '%' },
        capeJkg: { field: 'CAPE_Sfc', kind: 'single-level', parameter: [7, 6], surface: [1], unit: 'J/kg', sentinel: [-1, -999] },
        pblHeightM: { field: 'HPBL_Sfc', kind: 'single-level', parameter: [3, 18], surface: [1, 0], unit: 'm' },
        u10mMps: { field: 'UGRD_AGL-10m', kind: 'single-level', parameter: [2, 2], surface: [103, 10], unit: 'm/s' },
        v10mMps: { field: 'VGRD_AGL-10m', kind: 'single-level', parameter: [2, 3], surface: [103, 10], unit: 'm/s' }
      },
      auxLevels: {
        spfhKgKg: { field: 'SPFH', kind: 'isobaric-level', parameter: [1, 0], surface: [100], unit: 'kg/kg' },
        uWindMps: { field: 'UGRD', kind: 'isobaric-level', parameter: [2, 2], surface: [100], unit: 'm/s' },
        vWindMps: { field: 'VGRD', kind: 'isobaric-level', parameter: [2, 3], surface: [100], unit: 'm/s' }
      },
      fields: {
        staticTerrain: { field: 'HGT_Sfc', kind: 'time-invariant', parameter: [3, 5], surface: [1, 0] },
        height: { field: 'HGT', kind: 'isobaric-level', parameter: [3, 5], surface: [100] },
        surfacePressure: { field: 'PRES_Sfc', kind: 'single-level', parameter: [3, 0], surface: [1] },
        temperature2m: { field: 'TMP_AGL-2m', kind: 'single-level', parameter: [0, 0], surface: [103, 2] },
        specificHumidity2m: { field: 'SPFH_AGL-2m', kind: 'single-level', parameter: [1, 0], surface: [103, 2] },
        sensibleHeatFlux: { field: 'SHTFL_Sfc', kind: 'single-level', parameter: [0, 11], surface: [1, 0], scale: 1 },
        latentHeatFlux: { field: 'LHTFL_Sfc', kind: 'single-level', parameter: [0, 10], surface: [1, 0], scale: 1 },
        temperature: { field: 'TMP', kind: 'isobaric-level', parameter: [0, 0], surface: [100] },
        precipitation: { field: 'APCP-Accum1h_Sfc', kind: 'single-level', parameter: [1, 8], surface: [1, 0], statistic: 1 }
      }
    }
  };
  const hrdpsSource = splitSource(hrdpsProduct);
  const PRIMARY = 'https://dd.weather.gc.ca', MIRROR = 'https://hpfx.collab.science.gc.ca';
  const withUpstream = (upstream: object) => splitSource({ ...hrdpsProduct, upstream: { ...hrdpsProduct.upstream, ...upstream } });
  const mirrored = () => withUpstream({ fetchConcurrency: 1, mirrorUrlTemplates: [hrdpsProduct.upstream.urlTemplate.replace(PRIMARY, MIRROR)] });
  const target = () => createNormalizedFrameTarget(2, 2, false, true);

  /** One field on the 2x2 rotated grid (template 3.1); `overrides` switches to 8-bit simple packing, `drt` 40 to a zero-bit JPEG 2000 header. */
  function rotatedGrib(f: { param: readonly [number, number]; surface: Surface; hour: number; value: number; template?: 0 | 8; start?: number;
    overrides?: Readonly<Record<number, number>>; drt?: 0 | 40; decimalScale?: number }): Uint8Array {
    const points = hrdpsGrid.width * hrdpsGrid.height, reference = new Date(CYCLE), template = f.template ?? 0, simple = f.overrides !== undefined;
    const latitude = (offset: number, degrees: number): GribField => {
      const micro = Math.round(Math.abs(degrees) * 1e6);
      return [offset, 4, degrees < 0 ? (0x80000000 | micro) >>> 0 : micro];
    };
    const longitude = (offset: number, degrees: number): GribField => [offset, 4, Math.round((((degrees % 360) + 360) % 360) * 1e6)];
    const s1 = gribSection(1, 21, [[5, 2, 54], [7, 2, 0], [9, 1, 28], [10, 1, 1], [11, 1, 1], ...gribTime(12, reference), [20, 1, 1]]);
    const s3 = gribSection(3, 84, [[6, 4, points], [12, 2, 1], [14, 1, 6], [30, 4, hrdpsGrid.width], [34, 4, hrdpsGrid.height],
      latitude(46, hrdpsGrid.lat0), longitude(50, hrdpsGrid.lon0), [54, 1, 56],
      latitude(55, hrdpsGrid.lat0 + (hrdpsGrid.height - 1) * hrdpsGrid.dy), longitude(59, hrdpsGrid.lon0 + (hrdpsGrid.width - 1) * hrdpsGrid.dx),
      [63, 4, Math.round(hrdpsGrid.dx * 1e6)], [67, 4, Math.round(hrdpsGrid.dy * 1e6)], [71, 1, 64],
      latitude(72, hrdpsGrid.southPoleLatDeg), longitude(76, hrdpsGrid.southPoleLonDeg)]);
    const end = new Date(reference.getTime() + f.hour * 3_600_000);
    const s4 = gribSection(4, template ? 58 : 34, [[7, 2, template], [9, 1, f.param[0]], [10, 1, f.param[1]], [11, 1, 2], [17, 1, 1],
      [18, 4, template ? f.start ?? 0 : f.hour], ...gribSurface(22, ...f.surface), ...gribSurface(28, 255, null),
      ...(template ? [...gribTime(34, end), [41, 1, 1], [46, 1, 1], [47, 1, 2], [48, 1, 1], [49, 4, f.hour - (f.start ?? 0)], [53, 1,
        255]] as GribField[] : [])]);
    const drt = f.drt ?? 0;
    const s5 = gribSection(5, drt === 40 ? 23 : 21, [[5, 4, points], [9, 2, drt], [17, 2, signed16(f.decimalScale ?? 0)], [19, 1, simple ? 8 : 0]]);
    s5.view.setFloat32(11, f.value);
    const s7 = gribSection(7, 5 + (simple ? points : 0));
    for (const [index, value] of Object.entries(f.overrides ?? {})) s7.bytes[5 + Number(index)] = Math.round(value - f.value);
    return gribMessage([s1, s3, s4, s5, gribSection(6, 6, [[5, 1, 255]]), s7]);
  }

  const HRDPS_VALUES: Record<string, number> = { HGT_Sfc: 250, PRES_Sfc: 98500, 'TMP_AGL-2m': 293, 'SPFH_AGL-2m': 0.008, SHTFL_Sfc: 180, LHTFL_Sfc: 90,
    'APCP-Accum1h_Sfc': 1.5, TCDC_Sfc: 40, CAPE_Sfc: -999, HPBL_Sfc: 1200, SPFH: 0.006, 'UGRD_AGL-10m': 10, UGRD: 10 };
  function hrdpsResponse(url: string): Response {
    const match = /_MSC_HRDPS_(.+?)(?:_ISBL_(\d{4}))?_RLatLon0\.0225_PT(\d{3})H\.grib2$/.exec(url);
    if (!match) throw new Error(`Unexpected HRDPS URL ${url}`);
    const [, field, levelRaw, hourRaw] = match, level = levelRaw ? Number(levelRaw) : null, hour = Number(hourRaw);
    const spec = hrdpsSource.specs[field!]!, accumulated = spec.templateNumber === 8;
    const value = field === 'HGT' ? (level === 1000 ? 150 : 1500) : field === 'TMP' ? (level === 1000 ? 290 : 280) : HRDPS_VALUES[field!] ?? 0;
    return new Response(Buffer.from(rotatedGrib({ template: accumulated ? 8 : 0, param: [spec.parameterCategory, spec.parameterNumber],
      surface: [spec.firstFixedSurfaceType, level !== null ? level * 100 : spec.firstFixedSurfaceValue], hour, start: accumulated ? hour - 1 : undefined, value,
      overrides: field === 'CAPE_Sfc' ? { 1: -799 } : undefined })));
  }
  const toPrimary = (url: string) => hrdpsResponse(url.replace(MIRROR, PRIMARY));

  it('constructs MSC Datamart URLs, sentinel probes, and acquires rotated-latlon isobaric frames with CAPE sentinel masking and wind rotation', async () => {
    expect(splitGribFieldUrl(hrdpsSource, 'HGT_Sfc', CYCLE)).toBe(
      'https://dd.weather.gc.ca/20261008/WXO-DD/model_hrdps/continental/2.5km/00/000/20261008T00Z_MSC_HRDPS_HGT_Sfc_RLatLon0.0225_PT000H.grib2');
    expect(splitGribFieldUrl(hrdpsSource, 'TMP', CYCLE, { hour: 2, level: 850, baseUrl: 'https://mirror.example.com/eccc/' })).toBe(
      'https://mirror.example.com/eccc/20261008/WXO-DD/model_hrdps/continental/2.5km/00/002/20261008T00Z_MSC_HRDPS_TMP_ISBL_0850_RLatLon0.0225_PT002H.grib2');
    const sentinels = splitGribRunSentinelUrls(hrdpsSource, CYCLE);
    for (const [field, hour, level] of [['HGT_Sfc'], ['HGT', 2, 1000], ['TMP', 2, 850], ['APCP-Accum1h_Sfc', 2]] as const) {
      expect(sentinels).toContain(splitGribFieldUrl(hrdpsSource, field, CYCLE, hour === undefined ? undefined : { hour, level }));
    }
    const active = Uint32Array.of(0, 1);
    const session = await open(hrdpsSource, { activeIndices: active, fetchImpl: async input => hrdpsResponse(String(input)), concurrency: 16 });
    const frame = await session.acquire(2, target());
    validateNormalizedFrame(frame, active, hrdpsGrid, 2, hrdpsProduct.layers, 'isobaric');
    expect(frame.pressureLevelsHpa).toEqual([1000, 850]);
    expect(frame.pressurePa).toBeUndefined();
    expect([...frame.terrainM]).toEqual([250, 250]);
    expect(frame.hgtM.map(level => [...level])).toEqual([[150, 150], [1500, 1500]]);
    expect([...frame.sensibleHeatFluxWm2]).toEqual([180, 180]);
    expect([...frame.latentHeatFluxWm2]).toEqual([90, 90]);
    expect([...frame.precipitationMmPerHour!]).toEqual([1.5, 1.5]);
    expect(frame.intervals.fluxWindow).toEqual({ start: '2026-10-08T01:00:00.000Z', end: '2026-10-08T02:00:00.000Z' });
    expect(frame.intervals.fluxSourceWindow).toEqual({ start: '2026-10-08T02:00:00.000Z', end: '2026-10-08T02:00:00.000Z' });
    expect(frame.intervals.usedCompanion).toBe(false);
    expect(frame.auxSurface!.capeJkg!.missing[0]).toBe(1);
    expect(Number.isNaN(frame.auxSurface!.capeJkg!.values[0])).toBe(true);
    expect(frame.auxSurface!.capeJkg!.missing[1]).toBe(0);
    expect(frame.auxSurface!.capeJkg!.values[1]).toBe(-799);
    const cape = { param: [7, 6], surface: [1, null], hour: 2 } as const;
    const decodedCape = decodeSplitGribField(hrdpsSource, rotatedGrib({ ...cape, value: -1, overrides: { 1: 0, 2: 200 } }), Uint32Array.of(0, 1, 2), undefined,
      { sentinel: [-1, -999] });
    expect([...decodedCape.missing]).toEqual([1, 0, 0]);
    expect(Number.isNaN(decodedCape.values[0])).toBe(true);
    expect([...decodedCape.values.slice(1)]).toEqual([0, 200]);
    const constantJ2k = rotatedGrib({ ...cape, value: -10, drt: 40, decimalScale: 1 });
    const j2kPool = async () => { throw new Error('zero-bit DRT 5.40 must not spawn J2K workers'); };
    const unmaskedJ2k = await decodeSplitGribFieldAsync(hrdpsSource, constantJ2k, Uint32Array.of(0, 1), undefined, { j2kPool });
    expect([...unmaskedJ2k.values]).toEqual([-1, -1]);
    expect([...unmaskedJ2k.missing]).toEqual([0, 0]);
    const maskedJ2k = await decodeSplitGribFieldAsync(hrdpsSource, constantJ2k, Uint32Array.of(0, 1), undefined, { sentinel: [-1, -999], j2kPool });
    expect([...maskedJ2k.missing]).toEqual([1, 1]);
    expect(maskedJ2k.values.every(Number.isNaN)).toBe(true);
    // Grid-relative (u=10, v=0) rotated to Earth-relative preserves speed 10 m/s with nonzero meridional component
    const u10 = frame.auxSurface!.u10mMps!.values[0]!, v10 = frame.auxSurface!.v10mMps!.values[0]!;
    expect(Math.hypot(u10, v10)).toBeCloseTo(10, 5);
    expect(Math.abs(v10)).toBeGreaterThan(1);
  });

  it('reuses only the planned HRDPS cycle terrain in isolated shards and verifies the source receipt', async () => {
    const cacheDir = await temp.dir(), requests: string[] = [];
    const fetchImpl: typeof fetch = async input => {
      requests.push(String(input));
      return hrdpsResponse(String(input));
    };
    const planner = await open(hrdpsSource, { cacheDir, fetchImpl });
    const receipt = await planner.cacheTerrain();
    expect(requests).toEqual([splitGribFieldUrl(hrdpsSource, 'HGT_Sfc', CYCLE)]);
    for (const hour of [1, 2]) {
      const shardDir = await temp.dir();
      await cp(cacheDir, shardDir, { recursive: true });
      const shard = await open(hrdpsSource, { cacheDir: shardDir, activeIndices: Uint32Array.of(0, 1), fetchImpl });
      const frame = await shard.acquire(hour, target());
      expect(frame.receipt.objects).toContainEqual({ ...receipt, cacheHit: true });
      expect([...frame.terrainM]).toEqual([250, 250]);
      expect(shard.stats.cacheHits).toBe(1);
    }
    expect(requests.filter(url => url.includes('_HGT_Sfc_'))).toEqual([receipt.url]);
    const other = await open(hrdpsSource, { cacheDir, cycle: '2026-10-08T06:00:00Z', offline: true });
    await expect(other.cacheTerrain()).rejects.toThrow('offline cache miss');
  });

  it('reads objects from a configured mirror, falls back to the primary host per object and stops trying a failing mirror', async () => {
    const requests: { url: string; agent: string | null }[] = [];
    let mirrorUp = true;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      requests.push({ url, agent: new Headers(init?.headers).get('user-agent') });
      if (url.startsWith(MIRROR) && (!mirrorUp || url.includes('_TMP_ISBL_0850_'))) return new Response('missing', { status: 404 });
      return toPrimary(url);
    };
    const session = await open(mirrored(), { activeIndices: Uint32Array.of(0, 1), fetchImpl });
    const frame = await session.acquire(1, target());
    const objects = frame.receipt.objects as readonly { url: string }[];
    expect(objects.every(object => object.url.startsWith(`${PRIMARY}/`))).toBe(true);
    expect(requests.every(request => request.agent?.startsWith('av-layers-forecast'))).toBe(true);
    const tmp850 = requests.filter(request => request.url.includes('_TMP_ISBL_0850_') && request.url.includes('PT001H'));
    expect(tmp850.map(request => new URL(request.url).host)).toEqual(['hpfx.collab.science.gc.ca', 'dd.weather.gc.ca']);
    expect(session.stats).toMatchObject({ mirrorFallbacks: 1, mirrorDownloads: objects.length - 1, retries: 0 });
    expect(session.stats.downloadMs).toBeGreaterThan(0);
    expect(session.stats.decodeMs).toBeGreaterThan(0);
    // Down mirror: it keeps getting tries until it has failed 3 objects and more than a fifth of its tries.
    mirrorUp = false;
    requests.length = 0;
    const triesBefore = session.stats.mirrorDownloads + session.stats.mirrorFallbacks;
    await session.acquire(2, target());
    const hosts = requests.map(request => new URL(request.url).host), lastMirror = hosts.lastIndexOf('hpfx.collab.science.gc.ca');
    let failures = 1, tries = triesBefore, expected = 0;
    while (failures < 3 || failures * 5 < tries) { failures += 1; tries += 1; expected += 1; }
    expect(hosts.filter(host => host.startsWith('hpfx.')).length).toBe(expected);
    expect(lastMirror).toBeLessThan(hosts.length - 1);
    expect(hosts.slice(lastMirror + 1).every(host => host === 'dd.weather.gc.ca')).toBe(true);
  });

  it('falls back to the primary when a mirror answers 200 with a body that does not decode', async () => {
    const hosts: string[] = [], cacheDir = await temp.dir();
    const fetchImpl: typeof fetch = async input => {
      const url = String(input);
      hosts.push(new URL(url).host);
      return url.startsWith(MIRROR) ? new Response('<html>maintenance</html>', { status: 200 }) : hrdpsResponse(url);
    };
    const session = await open(mirrored(), { activeIndices: Uint32Array.of(0, 1), cacheDir, fetchImpl });
    const frame = await session.acquire(1, target());
    expect([...frame.temp2mK]).toEqual([293, 293]);
    expect(session.stats.mirrorDownloads).toBe(0);
    expect(session.stats.mirrorFallbacks).toBe(3);
    expect(hosts.slice(0, 6)).toEqual(Array(3).fill(['hpfx.collab.science.gc.ca', 'dd.weather.gc.ca']).flat());
    expect(hosts.slice(6).every(host => host === 'dd.weather.gc.ca')).toBe(true);
    // The cached object is the primary's valid copy.
    expect((await readdir(join(cacheDir, 'objects'))).length).toBeGreaterThan(0);
  });

  it('stops using a mirror that fails every other object', async () => {
    let mirrorCalls = 0;
    const fetchImpl: typeof fetch = async input => {
      const url = String(input);
      return url.startsWith(MIRROR) && mirrorCalls++ % 2 === 1 ? new Response('busy', { status: 503 }) : toPrimary(url);
    };
    const session = await open(mirrored(), { activeIndices: Uint32Array.of(0, 1), fetchImpl });
    await session.acquire(1, target());
    await session.acquire(2, target());
    expect(session.stats).toMatchObject({ mirrorDownloads: 3, mirrorFallbacks: 3 });
    expect(mirrorCalls).toBe(6);
  });

  const mirrorTiming = { stallMs: 200, timeoutMs: 10_000, deadlineMs: 10_000, initialConnectDeadlineMs: 200, backoffMs: 1, connectRetryMs: 40, mirrorRetryDelaysMs: [5, 15] };
  const unreachablePrimary = () => new TypeError('fetch failed', { cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) });

  it('retries a working mirror when the primary host has no route', async () => {
    const hostsByFile = new Map<string, string[]>();
    let hiccups = 0;
    const fetchImpl: typeof fetch = async input => {
      const url = String(input);
      const parsed = new URL(url);
      hostsByFile.set(parsed.pathname, [...(hostsByFile.get(parsed.pathname) ?? []), parsed.host]);
      if (url.startsWith(PRIMARY)) throw unreachablePrimary();
      if (url.includes('_TMP_ISBL_0850_') && hiccups++ === 0) return new Response('busy', { status: 503 });
      return toPrimary(url);
    };
    const session = await open(mirrored(), { activeIndices: Uint32Array.of(0, 1), fetchImpl, transferTiming: mirrorTiming });
    const frame = await session.acquire(1, target());
    const objects = frame.receipt.objects as readonly { url: string }[];
    expect(objects.every(object => object.url.startsWith(`${PRIMARY}/`))).toBe(true);
    expect(session.stats.mirrorDownloads).toBe(objects.length);
    expect(session.stats.mirrorFallbacks).toBe(1);
    const tmp850Path = new URL(objects.find(object => object.url.includes('_TMP_ISBL_0850_'))!.url).pathname;
    expect(hostsByFile.get(tmp850Path)).toEqual(['hpfx.collab.science.gc.ca', 'dd.weather.gc.ca', 'hpfx.collab.science.gc.ca']);
  });

  it('still fails at the initial connect deadline when the primary has no route and the mirror is dead', async () => {
    let mirrorCalls = 0;
    const fetchImpl: typeof fetch = async input => {
      const url = String(input);
      if (url.startsWith(PRIMARY)) throw unreachablePrimary();
      mirrorCalls += 1;
      return new Response('unavailable', { status: 503 });
    };
    const started = performance.now();
    const session = await open(mirrored(), { activeIndices: Uint32Array.of(0, 1), fetchImpl, transferTiming: { ...mirrorTiming, initialConnectDeadlineMs: 80, connectRetryMs: 35 } });
    await expect(session.acquire(1, target())).rejects.toThrow(/made no connection within 0\.08 s/);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(mirrorCalls).toBe(3);
  });

  it('parses the configured HRDPS mirror and fetch concurrency from models.json', () => {
    const source = splitSource(getProduct('hrdps')!);
    expect(source.upstream.fetchConcurrency).toBe(12);
    expect(source.upstream.mirrorUrlTemplates).toEqual([source.upstream.urlTemplate!.replace(`${PRIMARY}/`, `${MIRROR}/`)]);
  });

  it('uses the configured fetch concurrency and rejects mirrors that change the object path', async () => {
    let active = 0, peak = 0;
    const filled = laneBarrier(3);
    const fetchImpl: typeof fetch = async input => {
      active += 1; peak = Math.max(peak, active);
      // Terrain (HGT_Sfc) is fetched alone before the frame fields, so only the frame fields wait for three lanes.
      if (!String(input).includes('_HGT_Sfc_')) await filled();
      active -= 1;
      return hrdpsResponse(String(input));
    };
    await (await open(withUpstream({ fetchConcurrency: 3 }), { activeIndices: Uint32Array.of(0, 1), fetchImpl })).acquire(1, target());
    expect(peak).toBe(3);
    const mirror = (template: string) => () => withUpstream({ mirrorUrlTemplates: [template] });
    expect(mirror(`${MIRROR}/today/model_hrdps/{field}.grib2`)).toThrow('primary template path');
    expect(mirror(hrdpsProduct.upstream.urlTemplate.replace('https://', 'http://'))).toThrow();
    expect(() => withUpstream({ fetchConcurrency: 33 })).toThrow();
    for (const host of ['https://DD.weather.gc.ca', 'https://dd.weather.gc.ca:443', 'https://user:pw@hpfx.collab.science.gc.ca', 'https://hpfx.collab.science.gc.ca:8443']) {
      expect(mirror(hrdpsProduct.upstream.urlTemplate.replace(PRIMARY, host)), host).toThrow('primary template path');
    }
  });
});

it('region-decodes JPEG 2000 only for a few points and decodes shard-sized sets whole', () => {
  const pool = { size: 1, close: async () => {}, decode: vi.fn(), decodeSampled: vi.fn() };
  expect(j2kSamplingOptions(pool, MAX_REGION_DECODE_POINTS)).toEqual({ decodeJ2k: pool.decode, decodeJ2kSampled: pool.decodeSampled });
  expect(j2kSamplingOptions(pool, MAX_REGION_DECODE_POINTS + 1)).toEqual({ decodeJ2k: pool.decode });
  expect(j2kSamplingOptions(pool, 2_000_000)).not.toHaveProperty('decodeJ2kSampled');
});
