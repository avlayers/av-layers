import { appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseFields, parseIdx, sampleFieldValuesAsync } from '@azohra/meteo.grib';
import { INDEXED_PRODUCT } from '../../../../tests/model-fixtures.js';
import { gribMessage, gribSection } from '../../../../tests/sources-grib.js';
import { useTempDirs } from '../../../../tests/sources-temp.js';
import { acquireIndexedGribFrame, contractIndexToNativeIndex } from './acquire.ts';
import * as admission from './admission.ts';
import { inspectIndexedGribField } from './admission.ts';
import { IndexedGribError } from './errors.ts';
import { indexedGribCurrentSpecs, indexedGribPressureSpecs, indexedGribSurfaceSpecs } from './fields.ts';
import { admitIndexedGribRun, discoverIndexedGribRun } from './discover.ts';
import { indexedGribWindowStart, readIndexedGribStatisticalInterval, recoverTrailingWindow } from './intervals.ts';
import { IndexedGribTransport, selectIndexedGribRecord, selectUniqueRecord, type IndexResult } from './transport.ts';
import { compactIndexedGribSamples, IndexedGribFieldSampler } from './sampling.ts';
import { indexedSource } from './source.js';

const profile = indexedSource(INDEXED_PRODUCT), temp = useTempDirs();
afterEach(() => vi.useRealTimers());
const fixture = (name: string) => readFile(new URL(`./fixtures/${name}`, import.meta.url));
/** Differencing a 0-6 h window against its 0-3 h companion, with zero packing error unless overridden. */
const recover = (current: readonly number[], companion: readonly number[] | null, statistic: 'mean' | 'accumulation',
  options: Partial<Parameters<typeof recoverTrailingWindow>[0]> = {}) =>
  recoverTrailingWindow({ currentValues: Float64Array.from(current), currentMissing: new Uint8Array(current.length),
    companionValues: companion && Float64Array.from(companion), companionMissing: companion && new Uint8Array(companion.length),
    currentHours: 6, previousHours: 3, statistic, packingErrorCurrent: 0, packingErrorPrevious: 0, ...options });

describe('GFS interval reset and companion differencing', () => {
  it('uses hourly support through f120 and three-hour support from f123 across sparse output gaps', () => {
    const source = indexedSource({ ...INDEXED_PRODUCT, forecast: { ...INDEXED_PRODUCT.forecast, hours: [27, 120, 123, 384],
      intervalChange: { fromHour: 123, hours: 3 } } });
    expect([27, 120, 123, 384].map(hour => indexedGribSurfaceSpecs(source, hour).find(spec => spec.key === 'precipitation')!.forecast))
      .toEqual(['24-27 hour acc fcst', '114-120 hour acc fcst', '120-123 hour acc fcst', '378-384 hour acc fcst']);
  });

  it('resets six-hour GFS blocks', () => {
    expect([1, 2, 3, 6, 7, 9, 12, 13, 15, 18, 19, 24].map(hour => indexedGribWindowStart(profile, hour))).toEqual([0, 0, 0, 0, 6, 6, 6, 12, 12, 12, 18, 18]);
  });

  it('recovers 3-6 h mean 200 from 0-3 = 100 and 0-6 = 150', () => {
    const result = recover([150], [100], 'mean');
    expect(result.values).toEqual(Float32Array.of(200));
    expect(result.derivedHours).toBe(3);
  });

  it('retains a physically negative cooling flux', () => {
    expect(recover([-80], [-20], 'mean').values[0]).toBe(-140);
  });

  it('clamps only tiny negative accumulation quantization noise', () => {
    const noise = { packingErrorCurrent: 1e-10, packingErrorPrevious: 1e-10 };
    expect(recover([5e-11], [8e-11], 'accumulation', noise).values).toEqual(Float32Array.of(0));
    expect(recover([0.000001], [0.000002], 'accumulation', noise).values).toEqual(Float32Array.of(NaN));
  });

  it('preserves missing cells independently while differencing', () => {
    expect(recover([10, NaN, 8], [4, 2, NaN], 'accumulation', { currentMissing: Uint8Array.of(0, 1, 0), companionMissing: Uint8Array.of(0, 0, 1) }).values)
      .toEqual(Float32Array.of(2, NaN, NaN));
  });

  it('keeps float64 precision and treats the mask as authoritative before differencing', () => {
    const current = compactIndexedGribSamples([100000, 100000], [0, 1], 2), previous = compactIndexedGribSamples([99999.999, 2], [0, 0], 2);
    expect(current.values).toBeInstanceOf(Float64Array);
    expect(current.missing).toEqual(Uint8Array.of(0, 1));
    expect(Number.isNaN(current.values[1])).toBe(true);
    const result = recoverTrailingWindow({ currentValues: current.values, currentMissing: current.missing, companionValues: previous.values,
      companionMissing: previous.missing, currentHours: 6, previousHours: 3, statistic: 'accumulation', packingErrorCurrent: 0, packingErrorPrevious: 0 });
    expect(result.values[0]).toBeCloseTo(0.001 / 3, 9);
    expect(Number.isNaN(result.values[1])).toBe(true);
    expect(result.missing).toEqual(Uint8Array.of(0, 1));
  });

  it('recovers 250000 compact cells without boxed mappings and respects independent masks', () => {
    const count = 250_000, current = new Float64Array(count).fill(150), previous = new Float64Array(count).fill(100);
    const currentMissing = new Uint8Array(count), companionMissing = new Uint8Array(count);
    current[1] = 50; currentMissing[1] = 1; previous[2] = 50; companionMissing[2] = 1; current[3] = Number.NaN;
    const arrayFrom = vi.spyOn(Array, 'from'), typedMap = vi.spyOn(Float64Array.prototype, 'map');
    let derivedHours = 0;
    try {
      const recovered = recoverTrailingWindow({ currentValues: current, currentMissing, companionValues: previous, companionMissing,
        currentHours: 6, previousHours: 3, statistic: 'mean', packingErrorCurrent: 0, packingErrorPrevious: 0 });
      expect(arrayFrom).not.toHaveBeenCalled();
      expect(typedMap).not.toHaveBeenCalled();
      expect(recovered.values).toBeInstanceOf(Float32Array);
      expect(recovered.missing).toBeInstanceOf(Uint8Array);
      expect(recovered.values.byteLength + recovered.missing.byteLength).toBe(1_250_000);
      expect(recovered.values[0]).toBe(200);
      expect(recovered.missingCount).toBe(3);
      expect(recovered.missing.slice(0, 5)).toEqual(Uint8Array.of(0, 1, 1, 1, 0));
      expect(Number.isNaN(recovered.values[1])).toBe(true);
      derivedHours = recovered.derivedHours;
    } finally { arrayFrom.mockRestore(); typedMap.mockRestore(); }
    expect(derivedHours).toBe(3);
  });

  it('preserves cooling, quantization and mask behavior on the compact path', () => {
    const masks = { currentMissing: Uint8Array.of(0, 0, 1, 0), companionMissing: Uint8Array.of(0, 0, 0, 1), packingErrorCurrent: 1e-10,
      packingErrorPrevious: 1e-10 };
    const flux = recover([-80, -80, 22, 22], [-20, -20, 1, 1], 'mean', masks);
    expect(flux.values[0]).toBe(-140);
    expect(flux.missing).toEqual(Uint8Array.of(0, 0, 1, 1));
    const rain = recover([5e-11, 1e-6, 100, 100], [8e-11, 2e-6, 1, 1], 'accumulation', masks);
    expect(rain.values[0]).toBe(0);
    expect(rain.missing).toEqual(Uint8Array.of(0, 1, 1, 1));
    expect(rain.missingCount).toBe(3);
    expect(() => recover([1, 2, 3, 4], [1, 2, 3, 4], 'mean', { ...masks, currentMissing: Uint8Array.of(0) })).toThrow(/mask/);
  });

  it('handles direct three-hour compact windows without a companion', () => {
    const direct = { currentMissing: Uint8Array.of(0, 1, 0), currentHours: 3, previousHours: 0 };
    const flux = recover([-20, 9, 5], null, 'mean', direct);
    expect(flux.values[0]).toBe(-20);
    expect(flux.missing).toEqual(Uint8Array.of(0, 1, 0));
    const rain = recover([-20, 9, 5], null, 'accumulation', direct);
    expect(rain.missing).toEqual(Uint8Array.of(1, 1, 0));
    expect(rain.values[2]).toBeCloseTo(5 / 3);
  });

  it('marks Float32 overflow missing without changing finite boundaries', () => {
    const maxFloat32 = (2 - 2 ** -23) * 2 ** 127, direct = { currentHours: 3, previousHours: 0 };
    const compact = recover([1e39, -1e39, maxFloat32, -maxFloat32, 7, -0, 0], null, 'mean', { ...direct, currentMissing: Uint8Array.of(0, 0, 0, 0, 1, 0, 0) });
    expect(compact.missing).toEqual(Uint8Array.of(1, 1, 0, 0, 1, 0, 0));
    expect(compact.missingCount).toBe(3);
    expect(Number.isNaN(compact.values[0])).toBe(true);
    expect(Number.isNaN(compact.values[1])).toBe(true);
    expect(compact.values[2]).toBe(maxFloat32);
    expect(compact.values[3]).toBe(-maxFloat32);
    expect(Object.is(compact.values[5], -0)).toBe(true);
    expect(compact.values[6]).toBe(0);
    const rain = recover([3e39], null, 'accumulation', direct);
    expect(rain.missing).toEqual(Uint8Array.of(1));
    expect(Number.isNaN(rain.values[0])).toBe(true);
  });

  it('propagates finite masked and non-finite values without an external fixture', () => {
    const sampled = compactIndexedGribSamples([10, 42, Number.NaN], [0, 1, 0], 3);
    expect(sampled.missing).toEqual(Uint8Array.of(0, 1, 1));
    expect(sampled.values[0]).toBe(10);
    expect(Number.isNaN(sampled.values[1])).toBe(true);
    expect(Number.isNaN(sampled.values[2])).toBe(true);
    expect(sampled.missingCount).toBe(2);
    expect(() => compactIndexedGribSamples([1, 2], [0], 2)).toThrow(/mask count/);
  });
});

const FLUX = 'gfs-shtfl-ave-0-6h.grib2';
const fluxOptions = () => ({ cycle: '2026-08-11T18:00:00Z', spec: indexedGribSurfaceSpecs(profile, 6).find((candidate) => candidate.kind === 'sensible-flux')!,
  expectedStartHour: 0, expectedEndHour: 6 });
/** A writable copy of the 0-6 h flux fixture with a view on it and the offset of its section 5. */
async function fluxCopy() {
  const bytes = await fixture(FLUX), copy = Buffer.from(bytes);
  return { copy, view: new DataView(copy.buffer, copy.byteOffset, copy.byteLength), section5: parseFields(bytes)[0]!.section5.byteOffset - bytes.byteOffset };
}

describe('inventory admission and transport accounting', () => {
  function inventoryFetch(mode: 'complete' | 'unbounded' | 'missing-secondary' | 'duplicates' | 'conflict-5' | 'conflict-6'): typeof fetch {
    return async (input, init) => {
      const url = String(input);
      if (!url.endsWith('.idx')) {
        const hour = Number(/\.f(\d{3})$/.exec(url)?.[1]);
        const range = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('range') ?? '')!;
        const start = Number(range[1]), end = Number(range[2]);
        const specs = indexedGribCurrentSpecs(profile, hour).filter((spec) => spec.product === 'primary');
        const duplicatePosition = specs.findIndex((spec) => spec.key === 'precipitation') + 1;
        const bytes = gribMessage([{ bytes: new Uint8Array(4) }]);
        if (mode === `conflict-${hour}` && start / 24 === duplicatePosition) bytes[16] = 1;
        return new Response(Uint8Array.from(bytes), { status: 206, headers: { 'content-range': `bytes ${start}-${end}/100000` } });
      }
      const match = /gfs\.(\d{8})\/(\d{2})\/atmos\/gfs\.t\d{2}z\.(pgrb2b?\.0p25)\.f(\d{3})\.idx/.exec(String(input));
      if (!match) throw new Error(`Unexpected inventory URL ${String(input)}`);
      const [, date, cycleHour, productName, hourText] = match, hour = Number(hourText), stamp = `${date}${cycleHour}`;
      const product = productName === 'pgrb2b.0p25' ? 'secondary' : 'primary';
      let specs = indexedGribCurrentSpecs(profile, hour).filter((spec) => spec.product === product);
      if (mode === 'missing-secondary' && hour === 24 && product === 'secondary') specs = specs.filter((spec) => spec.key !== '625.tmp');
      const duplicateMode = mode === 'duplicates' || mode === 'conflict-5' || mode === 'conflict-6';
      if (duplicateMode && product === 'primary' && (hour === 5 || hour === 6 || hour === 24)) {
        const i = specs.findIndex((spec) => spec.key === 'precipitation');
        specs.splice(i, 0, specs[i]!);
      }
      const spacing = duplicateMode ? 24 : 100;
      const lines = specs.map((spec, i) => `${i + 1}:${i * spacing}:d=${stamp}:${spec.variable}:${spec.level}:${spec.forecast}:`);
      if (!(mode === 'unbounded' && hour === 3 && product === 'primary')) {
        lines.push(`${lines.length + 1}:${lines.length * spacing}:d=${stamp}:DUMMY:surface:unused:`);
      }
      return new Response(lines.join('\n'));
    };
  }

  it('labels complete inventories as decoded admission not checked', async () => {
    const result = await discoverIndexedGribRun(profile, { now: new Date('2026-10-30T08:00:00Z'), fetchImpl: inventoryFetch('complete') });
    expect(result).toMatchObject({ cycle: '2026-10-30T00:00:00Z', inventoryComplete: true, decodedAdmission: 'not-checked', availableHours: Array.from({ length: 24 }, (_, i) => i + 1) });
  });

  it('rejects an absent final hour before loading earlier inventories', async () => {
    const source = indexedSource({ ...profile.model, forecast: { ...profile.model.forecast, hours: [1, 2, 72] },
      upstream: { ...profile.upstream, discoveryCandidates: 1 } });
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 404 }));
    await expect(discoverIndexedGribRun(source, { now: new Date('2026-10-30T08:00:00Z'), fetchImpl })).rejects.toMatchObject({ code: 'run-unavailable' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0]![0])).toContain('.f072.idx');
  });

  it('waits for an earlier hour that lands after the final hour of a pinned cycle', async () => {
    vi.useFakeTimers();
    const baseFetch = inventoryFetch('complete');
    let late = true;
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) =>
      late && String(input).includes('pgrb2.0p25.f001.idx') ? new Response(null, { status: 404 }) : baseFetch(input, init));
    const pending = admitIndexedGribRun(profile, '2026-10-30T00:00:00Z', { fetchImpl });
    await vi.waitFor(() => { expect(fetchImpl.mock.calls.some(([url]) => String(url).includes('pgrb2.0p25.f001.idx'))).toBe(true); });
    late = false;
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(pending).resolves.toMatchObject({ cycle: '2026-10-30T00:00:00Z', inventoryComplete: true });
  });

  it('gives up on a pinned cycle that stays incomplete', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 404 }));
    const pending = admitIndexedGribRun(profile, '2026-10-30T00:00:00Z', { fetchImpl }).catch(error => error);
    await vi.advanceTimersByTimeAsync(26 * 60_000);
    expect(await pending).toMatchObject({ code: 'transport' });
    expect(fetchImpl).toHaveBeenCalledTimes(26);
  });

  it('refreshes missing final-hour fields before loading earlier inventories', async () => {
    const source = indexedSource({ ...profile.model, upstream: { ...profile.upstream, discoveryCandidates: 1 } });
    const fetchImpl = vi.fn(inventoryFetch('missing-secondary'));
    await expect(discoverIndexedGribRun(source, { now: new Date('2026-10-30T08:00:00Z'), fetchImpl })).rejects.toMatchObject({ code: 'run-unavailable' });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(fetchImpl.mock.calls.every(([url]) => String(url).endsWith('.f024.idx'))).toBe(true);
  });

  it('bounds inventory fan-out and drains terminal conflicts after an unavailable peer', async () => {
    const source = indexedSource({ ...profile.model, upstream: { ...profile.upstream, discoveryCandidates: 1 } });
    const baseFetch = inventoryFetch('complete');
    let releaseMissing!: () => void, releaseRest!: () => void, active = 0, peak = 0, settled = false;
    const missing = new Promise<void>(resolve => { releaseMissing = resolve; });
    const rest = new Promise<void>(resolve => { releaseRest = resolve; });
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith('.f024.idx')) return baseFetch(input, init);
      active++; peak = Math.max(peak, active);
      try {
        if (url.includes('pgrb2.0p25.f001')) { await missing; return new Response(null, { status: 404 }); }
        await rest;
        const response = await baseFetch(input, init);
        return url.includes('pgrb2b.0p25.f001') ? new Response((await response.text()).replaceAll('d=2026103000', 'd=1999010100')) : response;
      } finally { active--; }
    });
    const pending = discoverIndexedGribRun(source, { now: new Date('2026-10-30T08:00:00Z'), fetchImpl }).catch(error => error);
    void pending.then(() => { settled = true; });
    try {
      await vi.waitFor(() => { expect(active).toBe(8); });
      releaseMissing();
      await vi.waitFor(() => { expect(active).toBe(7); });
      expect(settled).toBe(false);
      releaseRest();
      expect(await pending).toMatchObject({ code: 'source-conflict' });
      expect(peak).toBe(8); expect(active).toBe(0);
      expect(fetchImpl).toHaveBeenCalledTimes(10);
    } finally { releaseMissing(); releaseRest(); await pending; }
  });

  it('aborts and drains all admitted inventory requests without starting another cycle', async () => {
    const source = indexedSource({ ...profile.model, upstream: { ...profile.upstream, discoveryCandidates: 1 } });
    const baseFetch = inventoryFetch('complete'), controller = new AbortController();
    let active = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).endsWith('.f024.idx')) return baseFetch(input, init);
      active++;
      try { return await new Promise<Response>((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true })); }
      finally { active--; }
    });
    const pending = discoverIndexedGribRun(source, { now: new Date('2026-10-30T08:00:00Z'), fetchImpl, signal: controller.signal }).catch(error => error);
    try {
      await vi.waitFor(() => { expect(active).toBe(8); });
      controller.abort(new Error('cancel discovery'));
      expect(await pending).toMatchObject({ message: 'cancel discovery' });
      expect(active).toBe(0);
      expect(fetchImpl).toHaveBeenCalledTimes(10);
    } finally { controller.abort(); await pending; }
  });

  it('rejects candidate runs with an unbounded required record or a missing secondary level', async () => {
    for (const mode of ['unbounded', 'missing-secondary'] as const) {
      const refusal = await discoverIndexedGribRun(profile, { now: new Date('2026-10-30T08:00:00Z'), fetchImpl: inventoryFetch(mode) })
        .then(() => { throw new Error('Expected discovery to reject incomplete inventory'); }, (error: IndexedGribError) => error);
      expect(refusal).toBeInstanceOf(IndexedGribError);
      expect(refusal.code).toBe('run-unavailable');
      expect(refusal.details?.failures).toHaveLength(6);
      expect(JSON.stringify(refusal.details?.failures)).toContain(mode === 'unbounded' ? 'unsupported byte range' : '625.tmp');
    }
  });

  it('verifies duplicate bytes before discovery reports inventory completeness', async () => {
    const options = { now: new Date('2026-10-30T08:00:00Z') };
    const result = await discoverIndexedGribRun(profile, { ...options, fetchImpl: inventoryFetch('duplicates') });
    expect(result).toMatchObject({ inventoryComplete: true, decodedAdmission: 'not-checked' });
    expect(result.duplicates.some((item) => item.key === 'precipitation' && item.role === 'current')).toBe(true);
    expect(result.duplicates.some((item) => item.key === 'precipitation' && item.role === 'companion')).toBe(true);
    expect(result.duplicates.map(item => [item.role, /\.f(\d{3})$/.exec(item.url)![1]])).toEqual([
      ['current', '005'], ['current', '006'], ['companion', '005'], ['current', '024']
    ]);
    for (const mode of ['conflict-5', 'conflict-6'] as const) {
      await expect(discoverIndexedGribRun(profile, { ...options, fetchImpl: inventoryFetch(mode) })).rejects.toMatchObject({ code: 'record-ambiguous' });
    }
  });

  it('throws from acquisition for conflicts in either current or predecessor precipitation', async () => {
    vi.spyOn(admission, 'inspectIndexedGribField').mockImplementation((_profile, _bytes, options) => {
      const interval = options.spec.statistic === 'instant'
        ? { kind: 'instant', start: '2026-10-30T06:00:00Z', end: '2026-10-30T06:00:00Z' }
        : { kind: 'window', start: '2026-10-30T00:00:00Z', end: `2026-10-30T0${options.expectedEndHour}:00:00Z`, process: 0, missingCount: 0,
            ranges: [{ process: 0, incrementType: 2, rangeUnit: 1, rangeLength: options.expectedEndHour, incrementUnit: 255, increment: 0 }] };
      const grid = { kind: 'latlon', gridKey: 'test' };
      return { grid, packingError: 0, receipt: { ...options.spec, grid, interval, unit: 'test', identification: {}, productMetadata: { typeOfGeneratingProcess: 2 } } } as unknown as ReturnType<typeof admission.inspectIndexedGribField>;
    });
    vi.spyOn(IndexedGribFieldSampler.prototype, 'sample').mockResolvedValue({ values: Float64Array.of(1), missing: Uint8Array.of(0), missingCount: 0 });
    try {
      for (const mode of ['conflict-5', 'conflict-6'] as const) {
        await expect(acquireIndexedGribFrame(profile, { cycle: '2026-10-30T00:00:00Z', hour: 6, activeIndices: Uint32Array.of(0),
          fetchImpl: inventoryFetch(mode) }))
          .rejects.toMatchObject({ code: 'record-ambiguous' });
      }
    } finally { vi.restoreAllMocks(); }
  });

  it('counts HTTP, persistent cache and in-memory index reads separately', async () => {
    const dir = await temp.dir('noaa-test-'), text = '1:0:d=2026081118:TMP:850 mb:6 hour fcst:\n2:10:d=2026081118:HGT:850 mb:6 hour fcst:\n';
    let calls = 0;
    const fetchImpl: typeof fetch = async () => { calls++; return new Response(text); };
    const first = new IndexedGribTransport({ cacheDir: dir, fetchImpl });
    await first.index('https://example.test/a.idx', '2026081118');
    await first.index('https://example.test/a.idx', '2026081118');
    expect(first.stats).toEqual({ networkRequests: 1, cacheReads: 0, memoryIndexHits: 1 });
    const second = new IndexedGribTransport({ cacheDir: dir, fetchImpl });
    await second.index('https://example.test/a.idx', '2026081118');
    expect(second.stats).toEqual({ networkRequests: 0, cacheReads: 1, memoryIndexHits: 0 });
    expect(calls).toBe(1);
  });
});

describe('bounded NOAA field transport', () => {
  const record = parseIdx('1:0:d=2026103000:TMP:surface:6 hour fcst:\n2:10:d=2026103000:HGT:surface:6 hour fcst:')[0]!;
  const url = 'https://example.test/field';

  function streamingFetch(chunks: number[], onCancel: () => void): typeof fetch {
    return async () => {
      let index = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (index === chunks.length) controller.close();
          else controller.enqueue(new Uint8Array(chunks[index++]!).fill(7));
        },
        cancel: onCancel,
      });
      return new Response(stream, { status: 206, headers: { 'content-range': 'bytes 0-9/20', 'content-length': '10' } });
    };
  }

  it('cancels an oversized stream even when Content-Length claims the expected size', async () => {
    let canceled = false;
    const transport = new IndexedGribTransport({ fetchImpl: streamingFetch([5, 6, 1_000], () => { canceled = true; }) });
    await expect(transport.field(url, record)).rejects.toMatchObject({ code: 'transport', message: expect.stringContaining('Oversized') });
    expect(canceled).toBe(true);
  });

  it('rejects a short stream and accepts exact chunked bytes', async () => {
    await expect(new IndexedGribTransport({ fetchImpl: streamingFetch([4, 5], () => {}) }).field(url, record)).rejects.toMatchObject({ code: 'transport', message: expect.stringContaining('Truncated') });
    const result = await new IndexedGribTransport({ fetchImpl: streamingFetch([4, 6], () => {}) }).field(url, record);
    expect(result.bytes).toEqual(Buffer.alloc(10, 7));
  });

  it('rejects an oversized cache file before accepting its receipt', async () => {
    const dir = await temp.dir('noaa-field-cache-');
    const result = await new IndexedGribTransport({ cacheDir: dir, fetchImpl: streamingFetch([10], () => {}) }).field(url, record);
    await appendFile(join(dir, result.asset.file!), Buffer.alloc(1));
    const second = new IndexedGribTransport({ cacheDir: dir, fetchImpl: async () => { throw new Error('unexpected fetch'); } });
    await expect(second.field(url, record)).rejects.toMatchObject({ code: 'transport', message: expect.stringContaining('cache file size') });
    expect(second.stats).toMatchObject({ cacheReads: 0, networkRequests: 0 });
  });
});

describe('verified GFS duplicate selection', () => {
  const spec = { key: 'precipitation', variable: 'APCP', level: 'surface', forecast: '0-6 hour acc fcst' };
  const message = () => Buffer.from(gribMessage([{ bytes: new Uint8Array(4) }]));
  const indexFor = (count: number, length = 24, sentinel = true): IndexResult => {
    const lines = Array.from({ length: count }, (_, i) => `${i + 1}:${i * length}:d=2026103000:APCP:surface:0-6 hour acc fcst:`);
    if (sentinel) lines.push(`${count + 1}:${count * length}:d=2026103000:DUMMY:surface:other:`);
    const text = lines.join('\n');
    return { text, records: parseIdx(text), asset: { url: 'https://example.test/a.idx', range: null, sha256: '', size: text.length, file: null } };
  };
  const fetchMessages = (messages: Buffer[], mode?: 'truncated' | 'range' | 'status'): typeof fetch => async (_input, init) => {
    const range = new Headers(init?.headers).get('range')!;
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range)!.map(Number), bytes = messages[start! / 24]!;
    return new Response(Uint8Array.from(mode === 'truncated' ? bytes.subarray(0, bytes.length - 1) : bytes), {
      status: mode === 'status' ? 200 : 206,
      headers: { 'content-range': mode === 'range' ? 'bytes 0-23/*' : `bytes ${start}-${end}/${messages.length * 24}` },
    });
  };

  it('accepts only byte-identical complete messages and records sorted provenance', async () => {
    const index = indexFor(2);
    index.records.reverse();
    const a = message();
    const result = await selectIndexedGribRecord(new IndexedGribTransport({ fetchImpl: fetchMessages([a, a]) }), 'https://example.test/a', index, spec);
    expect(result.selected.record.offset).toBe(0);
    expect(result.duplicates).toMatchObject({ rule: 'full-grib-byte-identical-v1', selectedOffset: 0, candidates: [{ offset: 0, length: 24 }, { offset: 24, length: 24 }] });
    expect(result.duplicates!.candidates[0]!.asset.sha256).toBe(result.duplicates!.candidates[1]!.asset.sha256);
    expect(result.duplicates!.candidates.map((c) => c.idxLineNumber)).toEqual([1, 2]);
  });

  it('preserves unique selection without fetching and rejects strict duplicates', async () => {
    const fetchImpl: typeof fetch = async () => { throw new Error('unexpected fetch'); };
    const transport = new IndexedGribTransport({ fetchImpl });
    const index = indexFor(1);
    expect((await selectIndexedGribRecord(transport, 'https://example.test/a', index, spec)).selected.record.offset).toBe(0);
    expect(transport.stats.networkRequests).toBe(0);
    const duplicate = indexFor(2);
    expect(() => selectUniqueRecord(duplicate.records, duplicate.text, spec)).toThrow(/Ambiguous/);
  });

  it('refuses different packing encodings of numerically identical fields', async () => {
    const source = await fixture('gfs-tmp-850mb.grib2');
    let offset = 16;
    const sections = new Map<number, number>();
    while (offset < source.length - 4) {
      sections.set(source[offset + 4]!, offset);
      offset += source.readUInt32BE(offset);
    }
    const s5 = sections.get(5)!, s7 = sections.get(7)!;
    const encoded = (reference: number, binaryScale: number) => {
      const section5 = Buffer.from(gribSection(5, 21, [[5, 4, source.readUInt32BE(s5 + 5)], [15, 2, binaryScale]]).bytes);
      section5.writeFloatBE(reference, 11);
      const bytes = Buffer.concat([source.subarray(0, s5), section5,
        source.subarray(s5 + source.readUInt32BE(s5), s7), Buffer.from([0, 0, 0, 5, 7]), Buffer.from('7777')]);
      bytes.writeBigUInt64BE(BigInt(bytes.length), 8);
      return bytes;
    };
    const a = encoded(10, 0), b = encoded(10, 1);
    const original = await sampleFieldValuesAsync(parseFields(a)[0]!, [0, 500_000]);
    const changed = await sampleFieldValuesAsync(parseFields(b)[0]!, [0, 500_000]);
    expect(Array.from(original.values)).toEqual([10, 10]);
    expect(changed.values).toEqual(original.values);
    const fetchImpl: typeof fetch = async (_input, init) => {
      const start = Number(/^bytes=(\d+)-/.exec(new Headers(init?.headers).get('range')!)![1]);
      const bytes = start === 0 ? a : b;
      return new Response(Uint8Array.from(bytes), { status: 206, headers: { 'content-range': `bytes ${start}-${start + bytes.length - 1}/${a.length * 2}` } });
    };
    await expect(selectIndexedGribRecord(new IndexedGribTransport({ fetchImpl }), 'https://example.test/a', indexFor(2, a.length), spec)).rejects.toMatchObject({ code: 'record-ambiguous' });
  });

  it('rejects conflicting lengths, unbounded records, and excessive duplicates before fetching', async () => {
    const transport = new IndexedGribTransport({ fetchImpl: async () => { throw new Error('unexpected fetch'); } });
    const unequal = indexFor(2);
    unequal.records[1]!.length = 25;
    await expect(selectIndexedGribRecord(transport, 'https://example.test/a', unequal, spec)).rejects.toMatchObject({ code: 'record-ambiguous' });
    await expect(selectIndexedGribRecord(transport, 'https://example.test/a', indexFor(2, 24, false), spec)).rejects.toMatchObject({ code: 'record-missing' });
    await expect(selectIndexedGribRecord(transport, 'https://example.test/a', indexFor(9), spec)).rejects.toMatchObject({ code: 'record-ambiguous' });
    await expect(selectIndexedGribRecord(transport, 'https://example.test/a', indexFor(2, 32 * 1024 * 1024 + 1), spec)).rejects.toMatchObject({ code: 'record-ambiguous' });
    expect(transport.stats.networkRequests).toBe(0);
  });

  it('rejects bad range status, Content-Range, truncated body, and invalid GRIB envelopes', async () => {
    const a = message();
    for (const mode of ['status', 'range', 'truncated'] as const) {
      await expect(selectIndexedGribRecord(new IndexedGribTransport({ fetchImpl: fetchMessages([a, a], mode) }), 'https://example.test/a', indexFor(2), spec)).rejects.toMatchObject({ code: 'transport' });
    }
    for (const mutate of [(b: Buffer) => { b[0] = 0; }, (b: Buffer) => { b.writeBigUInt64BE(23n, 8); }, (b: Buffer) => { b[23] = 0; }]) {
      const invalid = Buffer.from(a);
      mutate(invalid);
      await expect(selectIndexedGribRecord(new IndexedGribTransport({ fetchImpl: fetchMessages([invalid, invalid]) }), 'https://example.test/a', indexFor(2), spec)).rejects.toMatchObject({ code: 'source-conflict' });
    }
  });


});

describe('GFS idx and PDT admission', () => {
  it('rejects the unbounded last record while accepting its bounded predecessor', () => {
    const text = '1:0:d=2026080612:TMP:850 mb:6 hour fcst:\n2:100:d=2026080612:HGT:850 mb:6 hour fcst:', records = parseIdx(text);
    const spec = { key: '850.tmp', variable: 'TMP', level: '850 mb', forecast: '6 hour fcst' };
    expect(selectUniqueRecord(records, text, spec).record.length).toBe(100);
    expect(() => selectUniqueRecord(records, text, { ...spec, key: '850.hgt', variable: 'HGT' })).toThrow(/unsupported byte range/);
  });

  it('rejects duplicate idx identities instead of skipping them', () => {
    const text = '1:0:d=2026080612:APCP:surface:0-3 hour acc fcst:\n2:100:d=2026080612:APCP:surface:0-3 hour acc fcst:';
    expect(() => selectUniqueRecord(parseIdx(text), text, { key: 'precipitation', variable: 'APCP', level: 'surface', forecast: '0-3 hour acc fcst' }))
      .toThrow(/Ambiguous/);
  });

  it('rejects a discrete PDT 4.8 increment', async () => {
    const field = parseFields(await fixture(FLUX))[0]!, section4 = Uint8Array.from(field.section4);
    new DataView(section4.buffer).setUint32(54, 1);
    expect(() => readIndexedGribStatisticalInterval(section4, field.identification)).toThrow(/continuous increment 0/);
  });

  it('admits the real continuous 0-6 h ecCodes fixture', async () => {
    const field = parseFields(await fixture(FLUX))[0]!, interval = readIndexedGribStatisticalInterval(field.section4, field.identification);
    expect(interval).toMatchObject({ kind: 'window', start: '2026-08-11T18:00:00.000Z', end: '2026-08-12T00:00:00.000Z', process: 0 });
    if (interval.kind === 'window') expect(interval.ranges[0]!.increment).toBe(0);
  });

  it('refuses unsupported GFS packing explicitly', async () => {
    const { copy, view, section5 } = await fluxCopy();
    view.setUint16(section5 + 9, 41);
    expect(() => inspectIndexedGribField(profile, copy, fluxOptions())).toThrow(expect.objectContaining({ code: 'unsupported-packing' }));
  });
});

describe('GFS decoded field receipt and sampling', () => {
  it('admits zero and rejects nonzero decimal-scaled constants across supported templates', async () => {
    const options = fluxOptions();
    for (const packing of [0, 2, 3, 40]) {
      for (const decimal of [1, -1]) {
        const { copy, view, section5 } = await fluxCopy(), grouped = packing === 2 || packing === 3;
        view.setUint16(section5 + 9, packing);
        view.setFloat32(section5 + 11, 100);
        view.setUint16(section5 + 17, decimal < 0 ? 0x8001 : 1);
        view.setUint8(section5 + 19, 0);
        if (grouped) view.setUint32(section5 + 31, 0);
        expect(100 * 10 ** -decimal).toBe(decimal === 1 ? 10 : 1000);
        expect(() => inspectIndexedGribField(profile, copy, options)).toThrow(expect.objectContaining({ code: 'unsupported-packing',
          details: expect.objectContaining({ packing,
          decimalScaleFactor: decimal, referenceValue: 100, bitsPerValue: 0, numberOfGroups: grouped ? 0 : null,
            encodingSha256: expect.stringMatching(/^[a-f0-9]{64}$/) }) }));
        view.setFloat32(section5 + 11, 0);
        const admitted = inspectIndexedGribField(profile, copy, options);
        expect(admitted.receipt.packing).toBe(packing);
        expect(Array.from((await sampleFieldValuesAsync(admitted.field, [0, 1])).values)).toEqual([0, 0]);
        view.setFloat32(section5 + 11, 100);
        view.setUint16(section5 + 17, 0);
        expect(inspectIndexedGribField(profile, copy, options).receipt.packing).toBe(packing);
        view.setUint16(section5 + 17, decimal < 0 ? 0x8001 : 1);
        if (grouped) view.setUint32(section5 + 31, 1);
        else view.setUint8(section5 + 19, 8);
        expect(inspectIndexedGribField(profile, copy, options).receipt.packing).toBe(packing);
      }
    }
  });

  it('routes all 21 height and temperature levels to their correct products', () => {
    const specs = indexedGribPressureSpecs(profile, 6);
    expect(specs).toHaveLength(42);
    expect(specs.filter((spec) => spec.product === 'secondary').map((spec) => spec.key)).toEqual(
      [875, 825, 775, 725, 675, 625].flatMap((level) => [`${level}.hgt`, `${level}.tmp`]));
  });

  it('admits the ecCodes instantaneous 850 mb temperature and rejects wrong time', async () => {
    const bytes = await fixture('gfs-tmp-850mb.grib2'), spec = indexedGribPressureSpecs(profile, 6).find((candidate) => candidate.key === '850.tmp')!;
    const options = (hour: number) => ({ cycle: '2026-08-11T18:00:00Z', spec, expectedStartHour: hour, expectedEndHour: hour });
    expect(inspectIndexedGribField(profile, bytes, options(6)).interval).toMatchObject({ kind: 'instant', start: '2026-08-12T00:00:00.000Z' });
    expect(() => inspectIndexedGribField(profile, bytes, options(3))).toThrow(/Wrong Indexed GRIB instant valid time/);
  });

  it('validates full identity, grid, product and statistical metadata on an ecCodes fixture', async () => {
    const bytes = await fixture(FLUX), inspected = inspectIndexedGribField(profile, bytes, fluxOptions());
    expect(inspected.grid.gridKey).toBe('82e6ec43e0df1933');
    expect(inspected.receipt.identification.centre).toBe(7);
    expect(inspected.receipt.productMetadata).toMatchObject({ productDefinitionTemplateNumber: 8, parameterCategory: 0, parameterNumber: 11,
      typeOfGeneratingProcess: 2 });
    expect(inspected.receipt.interval).toMatchObject({ kind: 'window', process: 0, start: '2026-08-11T18:00:00.000Z', end: '2026-08-12T00:00:00.000Z' });
    expect(inspected.receipt.packing).toBe(3);
    expect(inspected.receipt.packingError).toBeCloseTo(0.05);
    expect(() => inspectIndexedGribField(profile, bytes, { ...fluxOptions(), expectedStartHour: 3 })).toThrow(/Wrong Indexed GRIB statistical window/);
  });

  it('decodes GRIB sign-magnitude packing scales', async () => {
    const { copy, view, section5 } = await fluxCopy();
    view.setUint16(section5 + 15, 0x8002);
    view.setUint16(section5 + 17, 0x8001);
    expect(inspectIndexedGribField(profile, copy, fluxOptions()).packingError).toBe(1.25);
  });

  it('samples active native indexes through the public decoder API', async () => {
    const sampled = await sampleFieldValuesAsync(parseFields(await fixture(FLUX))[0]!, [0, 500_000, 1_038_239]);
    expect(sampled.values).toHaveLength(3);
    for (const value of sampled.values) expect(Number.isFinite(value)).toBe(true);
    expect(sampled.missingMask).toBeUndefined();
  });

  it('maps contract lon0=-180 indexes to native lon0=0 storage', () => {
    expect([0, 720, 1439, 1440 * 200 + 300].map(index => contractIndexToNativeIndex(profile, index))).toEqual([720, 0, 719, 1440 * 200 + 1020]);
  });
});
