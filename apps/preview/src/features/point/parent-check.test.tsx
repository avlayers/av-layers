import { deferred } from '~tests/client-fetch';
import { waitFor } from '~tests/wait-for.js';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { useState } from 'preact/hooks';
import { renderToString } from 'preact-render-to-string';
import { Window } from 'happy-dom';
import { assessHour, ApiClient, type PinnedBuild } from '@av/client';
import { starHour } from '~tests/hour-fixture';
import { compareParent } from './parent-badge';
import { ParentCheck } from './parent-check';
import { readParent } from '@av/client/route/parent';
import { Verdict } from './point-widgets';

const raw = { 'wind-gust-10m': 37 / 3.6, 'precip-rate': 0, 'storm-level': 0, 'cape-jkg': 150 };
const wind = starHour('hazard', 'gusts', 0, raw);
const clear = starHour(0, 'climb', 0, { ...raw, 'wind-gust-10m': 2.5 });
const point = { lat: 38.96, lon: -78.28, validMs: Date.parse(wind.validTime) };
const forcing = '2026-07-01T06:00:00Z', cycle = '2026-07-01T09:00:00Z';
const signal = new AbortController().signal;

function build(model: string, time = cycle, forcingModel?: string) {
  return {
    expiresAtMs: Infinity,
    manifest: {
      model, buildId: model + time, cycle: time, source: { forcingModel, forcingCycle: forcing },
      layers: Object.keys(wind.layers), frames: [{ id: wind.id, validTime: wind.validTime }],
      descriptors: {
        bounds: [-180, -90, 180, 90], maxSampleValues: 12,
        layers: { 'star-rating': { methodId: 'native-star-rating-v13' }, 'wind-gust-10m': { timeSupport: 'interval-maximum' } },
      },
    },
  } as unknown as PinnedBuild;
}

function setup(hour = wind, model = 'rrfs') {
  const child = build('wrf-va-1km', cycle, model), current = build(model), exact = build(model, forcing);
  const latest = vi.fn(async () => current), run = vi.fn(async () => exact);
  const sample = vi.fn(async () => ({ frames: [hour] }));
  const samples = vi.fn(async () => ({ points: [1, 0].map(index => ({ index, sample: { frames: [hour] } })) }));
  const api = { latest, sample, samples, run } as unknown as ApiClient;
  const request = { api, child, point, validMs: point.validMs };
  return { latest, sample, samples, run, current, exact, api, child, request };
}

function rollback() {
  const test = setup();
  const { current, exact } = test;
  current.manifest.buildId = 'run00';
  current.manifest.cycle = '2026-07-01T00:00:00Z';
  exact.manifest.buildId = 'run06';
  current.retained = [{ buildId: 'run06', cycle: forcing, manifestKey: 'run06', expiresAt: '2099-01-01T00:00:00Z' }];
  const row = { model: 'rrfs', available: true, latestBuildId: 'run00', rolledBackFrom: ['run06'] };
  const api = Object.assign(new ApiClient({ baseUrl: 'https://api.test', fetchImpl: async () => Response.json({ models: [row] }) }), test.api);
  return { ...test, api, row, request: { ...test.request, api } };
}

describe('nested parent check', () => {
  it('leads WRF-NOVA 0★ with the RRFS gust, compared run and actual forcing', async () => {
    const { request, child, current, sample } = setup();
    const result = await compareParent(request, signal);
    const stars = { ...assessHour(clear, child), text: '0★' };
    const { Badge, reading } = result!;
    const html = renderToString(<Badge reading={reading} stars={stars} units="metric" />);
    expect(reading.exactForcing).toBe(false);
    expect(html).toContain('RRFS 09Z');
    expect(html).toContain('RRFS 2026-07-01 09Z · later run');
    expect(html).toContain('Max gust 37 km/h');
    expect(html).toContain('WRF-NOVA forcing 2026-07-01 06Z');
    expect(html).toContain('WRF-NOVA 0★');
    expect(sample).toHaveBeenCalledWith(current, expect.objectContaining({ lat: point.lat, lon: point.lon, frames: [wind.id], priority: 'background' }));
  });

  it('shows one glyph for a storm on both sides of an edge, keeping missing checks from hiding it', async () => {
    const storm = starHour('hazard', 'storm', 1, { ...raw, 'storm-level': 3, 'cape-jkg': null });
    const { request, child } = setup(storm);
    const { Badge, reading } = (await compareParent(request, signal))!;
    const stars = { ...assessHour(storm, child), text: 'Storm' };
    const html = renderToString(<><Badge reading={reading} stars={stars} units="metric" /><Verdict stars={stars} /></>);
    expect(html.match(/<svg/g)).toHaveLength(1);
    expect(html).toContain('Storm');
    expect(html).toContain('RRFS');
    expect(html).toContain('WRF-NOVA');
  });

  it('omits the checked-clear parent, and never substitutes a nearby frame', async () => {
    const { request, sample } = setup(clear);
    expect(await compareParent(request, signal)).toBeNull();
    expect((await compareParent({ ...request, validMs: point.validMs + 1 }, signal))?.reading.state).toBe('unknown');
    expect(sample).toHaveBeenCalledTimes(1);
  });

  it('excludes the withdrawn forcing run before selection and requires the exact hour on the active parent', async () => {
    const { current, request, sample, run } = rollback();
    current.rolledBackFrom = ['run06'];
    const checked = vi.fn();
    const result = await compareParent(request, signal, checked);
    expect(result?.reading).toMatchObject({ state: 'warning', cycle: current.manifest.cycle, exactForcing: false });
    expect(checked).toHaveBeenCalledWith(false);
    expect(sample).toHaveBeenCalledWith(current, expect.anything());
    expect((await compareParent({ ...request, validMs: point.validMs + 1 }, signal, checked))?.reading.state).toBe('unknown');
    expect(checked).toHaveBeenLastCalledWith(false);
    expect(sample).toHaveBeenCalledOnce();
    expect(run).not.toHaveBeenCalled();
  });

  it('replaces a cached clear check on a catalog rollback and ignores a lagging retained list', async () => {
    const { request, api, child, current, sample, latest, run, row } = rollback();
    sample.mockResolvedValueOnce({ frames: [clear] });
    expect(await compareParent(request, signal)).toBeNull();
    const invalidate = vi.fn(), active = new AbortController();
    expect((await readParent(api, child, [point], active.signal, invalidate))[0]?.state).toBe('clear');
    expect(latest).toHaveBeenCalledOnce();
    expect(sample).toHaveBeenCalledOnce();
    await api.catalog();
    expect(invalidate).toHaveBeenCalledWith([expect.objectContaining({ state: 'unknown', assessment: null })]);
    vi.stubGlobal('navigator', { onLine: false });
    expect((await compareParent(request, signal))?.reading.state).toBe('unknown');
    vi.stubGlobal('navigator', { onLine: true });
    expect((await compareParent(request, signal))?.reading.state).toBe('warning');
    expect(sample).toHaveBeenLastCalledWith(current, expect.anything());
    expect((await readParent(api, child, [point], active.signal, invalidate))[0]?.state).toBe('warning');
    row.rolledBackFrom = ['unrelated'];
    await api.catalog();
    expect(invalidate).toHaveBeenCalledOnce();
    active.abort();
    expect(sample).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledOnce();
  });

  it('drops a clear reading when a legacy tab withdraws its ID without a model', async () => {
    const { request, api, child, sample } = rollback();
    sample.mockResolvedValueOnce({ frames: [clear] });
    expect(await compareParent(request, signal)).toBeNull();
    const invalidate = vi.fn();
    expect((await readParent(api, child, [point], signal, invalidate))[0]?.state).toBe('clear');
    api.rollbacks.merge([['run06', 5000]], 100);
    expect(invalidate).toHaveBeenCalledWith([expect.objectContaining({ state: 'unknown', assessment: null })]);
  });

  it('drops a clear answer completing after withdrawal without caching it', async () => {
    const { request, api, sample } = rollback();
    sample.mockImplementationOnce(async () => {
      await api.catalog();
      return { frames: [clear] };
    });
    const checked = vi.fn();
    expect((await compareParent(request, signal, checked))?.reading.state).toBe('unknown');
    expect(checked).toHaveBeenCalledWith(false);
    expect((await compareParent(request, signal))?.reading.state).toBe('warning');
  });

  it('keeps a displaced current parent unknown when only the device saw the rollback', async () => {
    const { request, current, sample } = setup(clear);
    expect(await compareParent(request, signal)).toBeNull();
    const withdrawn = new Map([[current.manifest.buildId, undefined]]);
    vi.stubGlobal('navigator', { onLine: false });
    const checked = vi.fn();
    expect((await compareParent({ ...request, withdrawn }, signal, checked))?.reading.state).toBe('unknown');
    vi.stubGlobal('navigator', { onLine: true });
    expect((await compareParent({ ...request, withdrawn }, signal, checked))?.reading.state).toBe('unknown');
    expect(checked.mock.calls).toEqual([[false], [false]]);
    expect(sample).toHaveBeenCalledOnce();
  });

  it('prefers the retained forcing cycle and falls back to current ICON only for a matching valid time', async () => {
    for (const retained of [true, false]) {
      const { current, exact, sample, request, run } = setup(wind, 'icon');
      Object.assign(current, { retained: [{ buildId: exact.manifest.buildId, cycle: forcing, expiresAt: '2099-01-01T00:00:00Z' }] });
      if (!retained) run.mockRejectedValue(new Error('expired'));
      const result = await compareParent(request, signal);
      expect(run).toHaveBeenCalledOnce();
      expect(sample).toHaveBeenCalledWith(retained ? exact : current, expect.anything());
      const { Badge, reading } = result!;
      expect(reading.cycle).toBe(retained ? forcing : cycle);
      expect(reading.forcing).toBe(forcing);
      expect(reading.exactForcing).toBe(retained);
      const badgeHtml = renderToString(<Badge reading={reading} units="metric" />);
      if (retained) {
        expect(badgeHtml).not.toContain('later run');
        expect(badgeHtml).not.toContain('ICON 06Z ');
      } else {
        expect(badgeHtml).toContain('ICON 09Z');
        expect(badgeHtml).toContain('later run');
      }
    }
  });

  it('drops expired evidence offline and starts fresh on a replacement parent from the same cycle', async () => {
    const { request, current, latest, sample } = setup();
    expect((await compareParent(request, signal))?.reading.state).toBe('warning');
    Object.assign(current, { expiresAtMs: 0 });
    vi.stubGlobal('navigator', { onLine: false });
    expect((await compareParent(request, signal))?.reading.state).toBe('unknown');
    vi.stubGlobal('navigator', { onLine: true });
    const next = build('rrfs');
    Object.assign(next.manifest, { buildId: 'replacement' });
    latest.mockResolvedValue(next);
    sample.mockResolvedValue({ frames: [clear] });
    expect(await compareParent(request, signal)).toBeNull();
    expect(sample).toHaveBeenLastCalledWith(next, expect.anything());
  });

  it('holds only the matching point, child and time offline and discards aborted reads', async () => {
    const { api, child, sample, latest, request } = setup();
    await compareParent(request, signal);
    vi.stubGlobal('navigator', { onLine: false });
    const result = await readParent(api, child, [point, { ...point, lon: -78 }, { ...point, validMs: point.validMs + 1 }], signal);
    expect(result.map(r => r.state)).toEqual(['warning', 'unknown', 'unknown']);
    expect((await readParent(api, { ...child }, [point], signal))[0]?.state).toBe('unknown');
    expect(latest).toHaveBeenCalledOnce();
    expect(sample).toHaveBeenCalledOnce();
    await expect(readParent(api, child, [point], AbortSignal.abort())).rejects.toHaveProperty('name', 'AbortError');
  });

  it.each(['warning', 'unknown'])('matches the direct %s badge after a delayed parent read and cancels on unmount', async state => {
    vi.useFakeTimers();
    const win = new Window();
    vi.stubGlobal('document', win.document);
    const host = document.createElement('div');
    const finger = new AbortController();
    const { request, latest, sample } = setup();
    const slow = deferred<{ frames: typeof wind[] }>();
    const mount = (drag: AbortController) =>
      render(<ParentCheck request={{ ...request, release: drag.signal }} units="metric" />, host);
    try {
      mount(finger);
      await vi.advanceTimersByTimeAsync(120);
      expect(latest).not.toHaveBeenCalled();
      render(null, host);
      finger.abort();
      await vi.advanceTimersByTimeAsync(400);
      expect(latest).not.toHaveBeenCalled();

      const next = new AbortController();
      sample.mockReturnValueOnce(slow.promise);
      mount(next);
      await vi.advanceTimersByTimeAsync(120);
      expect(latest).not.toHaveBeenCalled();
      next.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(sample).toHaveBeenCalledOnce();
      expect(host.textContent).toBe('');
      const response = { frames: state === 'warning' ? [wind] : [] };
      slow.resolve(response);
      await vi.advanceTimersByTimeAsync(0);

      const direct = setup();
      direct.sample.mockResolvedValue(response);
      const { Badge, reading } = (await compareParent(direct.request, signal))!;
      expect(reading.state).toBe(state);
      const control = document.createElement('div');
      render(<Badge reading={reading} units="metric" />, control);
      expect(host.innerHTML).toBe(control.innerHTML);
      render(null, control);
    } finally {
      render(null, host);
      await vi.advanceTimersByTimeAsync(120);
      win.close();
      vi.useRealTimers();
    }
  });

  it('keeps ParentCheck stable with inline onClear closures and distinguishes missing parent from clear', async () => {
    const { request, sample, api } = rollback();
    sample.mockResolvedValueOnce({ frames: [clear] });
    const win = new Window();
    const prevDoc = globalThis.document;
    globalThis.document = win.document as unknown as Document;
    const host = win.document.createElement('div') as unknown as HTMLElement;
    const states: boolean[] = [];
    function Wrapper() {
      const [isClear, setClear] = useState(false);
      return <>
        <ParentCheck request={request} units="metric" onClear={v => { states.push(v); setClear(v); }} />
        <span data-clear={String(isClear)} />
      </>;
    }
    try {
      render(<Wrapper />, host);
      await waitFor(() => expect(host.querySelector('[data-clear]')?.getAttribute('data-clear')).toBe('true'));
      await new Promise(r => setTimeout(r, 20));
      expect(sample).toHaveBeenCalledTimes(1);
      expect(states.at(-1)).toBe(true);
      await api.catalog();
      expect(states.at(-1)).toBe(false);
      await waitFor(() => expect(host.querySelector('[data-warning]')?.textContent).toContain('RRFS 00Z'));
      expect(sample).toHaveBeenCalledTimes(2);

      // Unknown forcing model (parentLookup === null) must call onClear(false), not true.
      const noParentChild = build('wrf-va-1km', cycle, 'unknown-model');
      const noParentClear = vi.fn();
      expect(await compareParent({ ...request, child: noParentChild }, signal, noParentClear)).toBeNull();
      expect(noParentClear).toHaveBeenCalledWith(false);
    } finally {
      render(null, host);
      globalThis.document = prevDoc;
      win.close();
    }
  });

  it('omits "later run" when forcing cycle is absent while keeping run hour on the fallback badge', async () => {
    const { request, child } = setup(wind);
    const noForcing = { ...child, manifest: { ...child.manifest, source: { forcingModel: 'rrfs' } } } as unknown as PinnedBuild;
    const { Badge, reading } = (await compareParent({ ...request, child: noForcing }, signal))!;
    expect(reading.exactForcing).toBe(false);
    expect(reading.forcing).toBeNull();
    const html = renderToString(<Badge reading={reading} units="metric" />);
    expect(html).toContain('RRFS 09Z');
    expect(html).not.toContain('later run');
  });
});
