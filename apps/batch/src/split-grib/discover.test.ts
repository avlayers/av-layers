import { getProduct } from '@av/contracts/models';
import { SPLIT_PRODUCT } from '~tests/model-fixtures.js';
import { splitSource } from './source.js';
const profile = splitSource(SPLIT_PRODUCT);
const hrdps = splitSource(getProduct('hrdps')!);
import { afterEach, describe, expect, it, vi } from 'vitest';
import { admitSplitGribRun, candidateSplitGribCycles, discoverSplitGribRun, splitGribRunSentinelUrls } from './discover.js';
import { splitGribFieldUrl } from './fields.js';
import { DEFAULT_PROBE_TIMEOUT_MS } from '@av/contracts';
afterEach(() => { vi.useRealTimers(); });

async function withProbeTimers<T>(start: () => Promise<T>): Promise<T> {
  vi.useFakeTimers();
  let settled = false;
  const pending = start().then(value => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }));
  void pending.then(() => { settled = true; }, () => { settled = true; });
  try {
    for (let step = 0; step < 40 && !settled; step++) await vi.advanceTimersByTimeAsync(250);
    const result = await pending;
    if (!result.ok) throw result.error;
    return result.value;
  } finally { vi.useRealTimers(); }
}

const now = new Date('2026-10-08T16:00:00Z');
const cycles = candidateSplitGribCycles(profile, now);
const lastHour = profile.model.forecast.hours.at(-1)!;
const latestRun = `/r/${cycles[0]!.slice(0, 16).replace(':', '%3A')}/`;

describe('ICON-EU run admission', () => {
  it('probes every required surface field and both profile and half-level endpoints', () => {
    const urls = splitGribRunSentinelUrls(profile, cycles[0]);
    expect(new Set(urls).size).toBe(urls.length);
    for (const field of ['CLAT', 'CLON']) expect(urls).toContain(splitGribFieldUrl(profile, field, cycles[0]));
    for (const field of ['PS', 'T_2M', 'QV_2M', 'ASHFL_S', 'ALHFL_S']) {
      expect(urls).toContain(splitGribFieldUrl(profile, field, cycles[0], { hour: lastHour }));
    }
    for (const field of ['T', 'P']) for (const level of [profile.modelLevels[0], profile.modelLevels.at(-1)]) {
      expect(urls).toContain(splitGribFieldUrl(profile, field, cycles[0], { hour: lastHour, level }));
    }
    for (const level of [profile.halfLevels[0], profile.halfLevels.at(-1)]) {
      expect(urls).toContain(splitGribFieldUrl(profile, 'HHL', cycles[0], { level }));
    }
  });
  it.each(['PS', 'T_2M', 'QV_2M', 'T', 'P', 'HHL'])('skips a run with a missing %s endpoint', async field => {
    const level = field === 'T' ? profile.modelLevels.at(-1) : field === 'P' ? profile.modelLevels[0] : field === 'HHL' ? profile.halfLevels[0] : undefined;
    const missing = splitGribFieldUrl(profile, field, cycles[0], { hour: lastHour, level });
    const fetchImpl = vi.fn<typeof fetch>(async input => new Response(null, { status: String(input) === missing ? 404 : 200 }));
    expect(await discoverSplitGribRun(profile, { now, fetchImpl })).toBe(cycles[1]);
    expect(fetchImpl.mock.calls.some(([input]) => String(input) === missing)).toBe(true);
    expect(fetchImpl.mock.calls.filter(([input]) => String(input) === missing)).toHaveLength(1);
  });
  it('bounds concurrent one-byte GET probes while admitting a complete run', async () => {
    let active = 0, maximum = 0, release = () => {}, occupied = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const full = new Promise<void>(resolve => { occupied = resolve; });
    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
      maximum = Math.max(maximum, ++active);
      expect(init?.method ?? 'GET').toBe('GET');
      expect(new Headers(init?.headers).get('Range')).toBe('bytes=0-0');
      if (active === 4) occupied();
      try { await gate; return new Response(null); } finally { active--; }
    });
    const pending = discoverSplitGribRun(profile, { now, fetchImpl });
    await full;
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    release();
    const result = await pending;
    expect(maximum).toBe(4);
    expect(active).toBe(0);
    expect(result).toBe(cycles[0]);
    expect(fetchImpl).toHaveBeenCalledTimes(splitGribRunSentinelUrls(profile, cycles[0]).length);
  });
  it.each(['transport', 408, 429, 503])('retries a transient %s probe before abandoning the latest run', async failure => {
    const sentinel = splitGribRunSentinelUrls(profile, cycles[0])[0], cancelled: ReturnType<typeof vi.fn>[] = [];
    let attempts = 0;
    const fetchImpl = vi.fn<typeof fetch>(async input => {
      const retry = String(input) === sentinel && ++attempts <= 2;
      if (retry && failure === 'transport') throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect timed out'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) });
      const cancel = vi.fn(); cancelled.push(cancel);
      return new Response(new ReadableStream({ cancel }), { status: retry ? Number(failure) : 200 });
    });
    expect(await withProbeTimers(() => discoverSplitGribRun(profile, { now, fetchImpl }))).toBe(cycles[0]);
    expect(attempts).toBe(3);
    expect(fetchImpl.mock.calls.every(([input]) => String(input).includes(latestRun))).toBe(true);
    expect(cancelled.every(cancel => cancel.mock.calls.length === 1)).toBe(true);
  });
  it('cancels missing-object response bodies before checking an older cycle', async () => {
    const sentinel = splitGribRunSentinelUrls(profile, cycles[0])[0], cancel = vi.fn();
    const fetchImpl = vi.fn<typeof fetch>(async input => String(input) === sentinel
      ? new Response(new ReadableStream({ cancel }), { status: 404 }) : new Response(null));
    expect(await discoverSplitGribRun(profile, { now, fetchImpl })).toBe(cycles[1]);
    expect(cancel).toHaveBeenCalledOnce();
  });
  it('reports exhausted probe URLs and transport causes for each candidate cycle', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect timed out'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) }); });
    const error = await withProbeTimers(() => discoverSplitGribRun(profile, { now, fetchImpl })).catch(error => error);
    expect(error.message).toContain('UND_ERR_CONNECT_TIMEOUT');
    expect(error.message).toContain('after 3 attempts');
    for (const cycle of cycles) expect(error.message).toContain(splitGribRunSentinelUrls(profile, cycle)[0]);
    expect(fetchImpl).toHaveBeenCalledTimes(cycles.length * 4 * 3);
  });
  it('bounds discovery time across retries and candidate cycles', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
    }));
    const pending = discoverSplitGribRun(profile, { now, fetchImpl }).catch(error => error);
    await vi.advanceTimersByTimeAsync(DEFAULT_PROBE_TIMEOUT_MS * profile.upstream.discoveryCandidates);
    expect((await pending).message).toContain('discovery deadline exceeded');
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('rejects a deadline that expires while cancelling the final successful response', async () => {
    vi.useFakeTimers();
    const last = splitGribRunSentinelUrls(profile, cycles[0]).at(-1);
    const fetchImpl = vi.fn<typeof fetch>(async input => new Response(new ReadableStream({ cancel() {
      if (String(input) === last) vi.advanceTimersByTime(DEFAULT_PROBE_TIMEOUT_MS * profile.upstream.discoveryCandidates);
    } })));
    await expect(discoverSplitGribRun(profile, { now, fetchImpl })).rejects.toThrow('discovery deadline exceeded');
  });
  it('cancels retry backoff before issuing another attempt', async () => {
    const controller = new AbortController();
    let released = () => {};
    const responseCancelled = new Promise<void>(resolve => { released = resolve; });
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(new ReadableStream({ cancel: released }), { status: 503 }));
    const pending = discoverSplitGribRun(profile, { now, fetchImpl, signal: controller.signal });
    await responseCancelled;
    controller.abort(new Error('cancel retry'));
    await expect(pending).rejects.toThrow('cancel retry');
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
  it('cancels active probes without admitting another batch or older cycle', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
    }));
    const pending = discoverSplitGribRun(profile, { now, fetchImpl, signal: controller.signal });
    controller.abort(new Error('cancel discovery'));
    await expect(pending).rejects.toThrow('cancel discovery');
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(fetchImpl.mock.calls.every(([input]) => String(input).includes(latestRun))).toBe(true);
  });
});

describe('pinned Split GRIB admission', () => {
  const firstHour = profile.model.forecast.hours[0]!;
  it('probes auxiliary fields at the first frame as well as the last', () => {
    const urls = splitGribRunSentinelUrls(profile, cycles[0]);
    expect(new Set(urls).size).toBe(urls.length);
    for (const field of ['PS', 'T_2M']) {
      expect(urls).toContain(splitGribFieldUrl(profile, field, cycles[0], { hour: firstHour }));
      expect(urls).toContain(splitGribFieldUrl(profile, field, cycles[0], { hour: lastHour }));
    }
  });
  it('waits for a field posted after the trigger fired', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const late = splitGribFieldUrl(profile, 'T_2M', cycles[0], { hour: firstHour });
    let posted = false;
    const fetchImpl = vi.fn<typeof fetch>(async input => new Response(null, { status: String(input) === late && !posted ? 404 : 206 }));
    const pending = admitSplitGribRun(profile, cycles[0]!, { fetchImpl });
    await vi.waitFor(() => { expect(fetchImpl.mock.calls.some(([url]) => String(url) === late)).toBe(true); });
    posted = true;
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(pending).resolves.toBe(cycles[0]);
  });
  it('gives up on a pinned cycle that stays incomplete', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const missing = splitGribFieldUrl(profile, 'PS', cycles[0], { hour: lastHour });
    const fetchImpl = vi.fn<typeof fetch>(async input => new Response(null, { status: String(input) === missing ? 404 : 206 }));
    const pending = admitSplitGribRun(profile, cycles[0]!, { fetchImpl }).catch(error => error);
    await vi.advanceTimersByTimeAsync(41 * 60_000);
    expect(String(await pending)).toMatch(/incomplete after 40 min/);
    expect(fetchImpl.mock.calls.filter(([url]) => String(url) === missing)).toHaveLength(41);
  });
  it('stops waiting when cancelled', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 404 }));
    await expect(admitSplitGribRun(profile, cycles[0]!, { fetchImpl, signal: AbortSignal.abort(new Error('Cancelled')) })).rejects.toThrow('Cancelled');
  });
  it('fails in under 4 min and names both hosts when no host answers', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const hrdpsCycle = candidateSplitGribCycles(hrdps, now)[0]!;
    const connectError = () => new TypeError('fetch failed', { cause: Object.assign(new Error('connect timed out'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) });
    const fetchImpl = vi.fn<typeof fetch>(async () => { throw connectError(); });
    const started = Date.now();
    let elapsedMs = -1;
    const pending = admitSplitGribRun(hrdps, hrdpsCycle, { fetchImpl }).catch(error => { elapsedMs = Date.now() - started; return error; });
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    const error = await pending;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/this machine cannot reach/);
    expect(error.message).toContain('dd.weather.gc.ca');
    expect(error.message).toContain('hpfx.collab.science.gc.ca');
    expect(elapsedMs).toBeGreaterThanOrEqual(0);
    expect(elapsedMs).toBeLessThan(4 * 60_000);
    const hosts = new Set(fetchImpl.mock.calls.map(([input]) => new URL(String(input)).hostname));
    expect(hosts).toEqual(new Set(['dd.weather.gc.ca', 'hpfx.collab.science.gc.ca']));
  });
  it('admits a cycle from the mirror when the primary is unreachable', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const hrdpsCycle = candidateSplitGribCycles(hrdps, now)[0]!;
    const fetchImpl = vi.fn<typeof fetch>(async input => {
      if (new URL(String(input)).hostname === 'dd.weather.gc.ca') {
        throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect timed out'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) });
      }
      return new Response(null, { status: 206 });
    });
    const pending = admitSplitGribRun(hrdps, hrdpsCycle, { fetchImpl });
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(pending).resolves.toBe(hrdpsCycle);
    const hosts = new Set(fetchImpl.mock.calls.map(([input]) => new URL(String(input)).hostname));
    expect(hosts).toEqual(new Set(['dd.weather.gc.ca', 'hpfx.collab.science.gc.ca']));
  });
  it('keeps the 40 min wait when the host answers with HTTP 503', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 503 }));
    let settled = false;
    const pending = admitSplitGribRun(profile, cycles[0]!, { fetchImpl }).catch(error => { settled = true; return error; });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(36 * 60_000);
    expect(String(await pending)).toMatch(/incomplete after 40 min/);
  });
});
