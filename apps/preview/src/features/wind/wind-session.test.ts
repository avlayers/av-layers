import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderedFrames } from '@av/contracts/publication';
import { fixtureBuild } from '~tests/forecast-fixture';
import { frameIntent } from '../../app/frame-intent';
import type { WindReference } from '@av/client/wind';
import type { WindHeight, WindStatus } from './wind-model';

const keyOf = (height: WindHeight, ref: WindReference = 'agl') => typeof height === 'number' ? `${ref}:${height}` : String(height);

const wind = vi.hoisted(() => ({ status: 'ready' as 'ready' | 'unavailable', sampleStatus: 'valid' as 'valid' | 'no-lift' | 'unavailable', groundM: null as number | null, warmTerrainGate: null as Promise<void> | null, bytes: 0, loads: [] as string[], unavailable: new Set<string>(), capacity: new Set<string>(), sources: [] as Array<{ frame: string; horizon: number | undefined; signal: AbortSignal | undefined; prepared: Set<string>; heights: Set<string>; prepare: ReturnType<typeof vi.fn>; keepHeights: (heights: WindHeight[], ref?: WindReference) => void; loadHeight: ReturnType<typeof vi.fn>; trimHeights: ReturnType<typeof vi.fn>; groundAt: ReturnType<typeof vi.fn>; warmTerrain: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }>, warmed: [] as Array<{ frame: string; height: WindHeight; reference: WindReference; signal: AbortSignal }>, gate: null as Promise<void> | null, loadGate: null as ((frame: string) => Promise<void> | null) | null, stride: null as number | null, overview: false, detailMissing: false, detailChecked: [] as string[], overviews: new Map<string, boolean>() }));

vi.mock('@av/client/wind', async importOriginal => {
  const actual = await importOriginal<typeof import('@av/client/wind')>();
  return {
    ...actual,
    WindCapacityError: class extends Error { readonly code = 'capacity'; },
    WindDataSource: class {
      get isOverview() { return wind.overview; }
      readonly overviewStride = wind.stride;
      readonly admitted = undefined;
      readonly horizon: number | undefined;
      signal: AbortSignal | undefined;
      frame = '';
      readonly prepared = new Set<string>();
      readonly heights = new Set<string>();
      constructor(_baseUrl?: string, options?: { horizon?: number }) { this.horizon = options?.horizon; wind.sources.push(this); }
      readonly load = vi.fn(async (request?: { frame?: string; height?: WindHeight; reference?: WindReference; overview?: boolean; signal?: AbortSignal }) => {
        this.frame = request?.frame ?? '';
        this.signal = request?.signal;
        this.heights.add(keyOf(request?.height ?? 'surface', request?.reference ?? 'agl'));
        wind.overviews.set(this.frame, request?.overview === true);
        wind.loads.push(this.frame);
        const pending = wind.loadGate?.(this.frame);
        if (pending) await pending;
        if (wind.capacity.has(this.frame)) throw new RangeError('Wind cache exceeds byte budget');
        return wind.unavailable.has(this.frame) ? 'unavailable' : wind.status;
      });
      readonly dispose = vi.fn(() => { wind.bytes = Math.max(0, wind.bytes - 1024); });
      readonly sample = vi.fn((_lat: number, _lon: number, height: WindHeight, reference: WindReference = 'agl') => ({
        u: wind.sampleStatus === 'valid' ? 1 : null,
        v: wind.sampleStatus === 'valid' ? 2 : null,
        status: wind.sampleStatus,
        height,
        reference
      }));
      readonly sampleRender = vi.fn((lat: number, lon: number, height: WindHeight, reference: WindReference = 'agl') => this.sample(lat, lon, height, reference));
      readonly prepare = vi.fn((height: WindHeight, _size?: number, reference: WindReference = 'agl') => {
        const k = keyOf(height, reference);
        this.prepared.add(k);
        const data = new Uint8Array([128, 128, 0, wind.sampleStatus === 'valid' ? 255 : 0]);
        return { bounds: [40, 35, 50, 45] as [number, number, number, number], data, size: 1, height, key: `prepared:${k}` };
      });
      readonly prepareAsync = async (height: WindHeight, options?: { reference?: WindReference }) => {
        const ref = options?.reference ?? 'agl';
        if (wind.overview && !this.hasHeight(height, ref)) await this.loadHeight(height, undefined, true, ref);
        return this.prepare(height, undefined, ref);
      };
      readonly hasPrepared = (height: WindHeight, _size?: number, reference: WindReference = 'agl') => this.prepared.has(keyOf(height, reference));
      readonly hasHeight = (height: WindHeight, reference: WindReference = 'agl') => !wind.overview || this.heights.has(keyOf(height, reference));
      readonly loadHeight = vi.fn(async (height: WindHeight, _signal?: AbortSignal, _evict?: boolean, reference: WindReference = 'agl') => { this.heights.add(keyOf(height, reference)); });
      readonly trimHeights = vi.fn((height: WindHeight, retain?: WindHeight, reference: WindReference = 'agl', retainReference: WindReference = 'agl') => {
        const keepA = keyOf(height, reference), keepB = retain !== undefined ? keyOf(retain, retainReference) : null;
        for (const item of [...this.heights]) if (item !== keepA && item !== keepB) this.heights.delete(item);
      });
      readonly keepHeights = vi.fn<(heights: WindHeight[], ref?: WindReference) => void>();
      readonly warmHeight = vi.fn(async (height: WindHeight, signal: AbortSignal, reference: WindReference = 'agl') => { wind.warmed.push({ frame: this.frame, height, reference, signal }); await wind.gate; });
      readonly groundAt = vi.fn(() => wind.groundM);
      readonly warmTerrain = vi.fn(async () => { await wind.warmTerrainGate; });
    }
  };
});

vi.mock('../../platform/discovery', async importOriginal => ({ ...await importOriginal<typeof import('../../platform/discovery')>(), windDetailMissed: (buildId: string) => { wind.detailChecked.push(buildId); return wind.detailMissing; } }));
vi.mock('@deck.gl/maplibre', () => ({ MapLibreOverlay: class { constructor(readonly props: unknown) {} setProps() {} finalize() {} } }));
vi.mock('./wind-barbs-atlas', () => ({ BARB_ICON_SIZE: 1, LABEL_ICON_SIZE: 1, CALM_BARB_KEY: 'calm',
  WindBarbAtlas: class { key() { return 'calm'; } flushLabels() {} } }));

import { createWindSession } from './wind-session';
import { WindOverlay } from './wind-overlay';

const opened: Array<{ destroy(): void }> = [];
// Wi-Fi: the full horizon warms; off Wi-Fi is bounded by the frame intent (wind-session-workstream.test.ts).
beforeEach(() => { vi.stubGlobal('navigator', { connection: { type: 'wifi' } }); });
afterEach(() => { for (const session of opened.splice(0)) session.destroy(); wind.bytes = 0; wind.sampleStatus = 'valid'; wind.groundM = null; wind.warmTerrainGate = null; wind.sources.length = 0; wind.warmed.length = 0; wind.gate = null; wind.loadGate = null; wind.stride = null; wind.overview = false; vi.useRealTimers(); });

function harness(initialZoom = 5, frameCount?: number, overlay?: WindOverlay) {
  wind.status = 'ready'; wind.sampleStatus = 'valid'; wind.groundM = null; wind.warmTerrainGate = null; wind.loads.length = 0; wind.unavailable.clear(); wind.capacity.clear(); wind.detailMissing = false; wind.detailChecked.length = 0; wind.overviews.clear();
  const withWind = (suffix: string) => {
    const build = fixtureBuild({ buildId: `20260101T000000Z-${suffix.repeat(36)}` });
    (build as { expiresAtMs: number }).expiresAtMs = Date.now() + 86_400_000;
    (build.manifest as unknown as { mapData: { sha256: string; bytes: number } }).mapData = { sha256: 'a', bytes: 1 };
    if (frameCount) {
      const first = build.manifest.frames[0]!;
      while (build.manifest.frames.length < frameCount) {
        const index = build.manifest.frames.length;
        build.manifest.frames.push({ ...first, id: `horizon-${index}`, validTime: new Date(Date.parse(first.validTime) + index * 3_600_000).toISOString() });
      }
    }
    return build;
  };
  const buildA = withWind('a'), buildB = withWind('b');
  const framesA = renderedFrames(buildA.manifest), framesB = renderedFrames(buildB.manifest);
  const statuses: WindStatus[] = [], qualities: boolean[] = [], fields: WindHeight[] = [], modes: string[] = [], displayed: boolean[] = [], grounds: Array<number | null> = [], stepped: number[] = [];
  let build = buildA, frame = framesA[0]!.id, height: WindHeight = 'surface', reference: WindReference = 'agl', fixedHeight: number | undefined, failed = false, zoom = initialZoom;
  let shownHour: { build: typeof buildA; frame: string } | null = null;
  const centre = { lng: 44.5, lat: 40.2 };
  let bounds = { west: 44.27798057856188, east: 44.72201942143812, south: 40.104612670852696, north: 40.29538732914732 };
  const clear = vi.fn(), prepared = vi.fn(), install = vi.fn(), pointWind = vi.fn();
  const session = createWindSession({
    apiBaseUrl: 'https://api.test', lowMemory: false,
    map: { getCenter: () => centre, getZoom: () => zoom, getBounds: () => ({ getWest: () => bounds.west, getEast: () => bounds.east, getSouth: () => bounds.south, getNorth: () => bounds.north }) },
    scheduler: { fetch: vi.fn() as unknown as typeof fetch },
    cache: { isBuildUnavailable: () => false, get allocatedBytes() { return wind.bytes; }, clear: vi.fn() },
    field: overlay ?? { install: (_field, value, mode) => { fields.push(height); modes.push(mode); install(_field, value, mode); }, setField: (_field, mode) => { fields.push(height); modes.push(mode); }, setPrepared: prepared, clear },
    publish: {
      status: status => statuses.push(status), quality: overview => qualities.push(overview),
      displayed: value => displayed.push(value), reservation: vi.fn(), pointWind,
      groundM: value => grounds.push(value),
      autoStep: next => { const previous = height; stepped.push(next); height = next; session.heightChanged(previous, 'msl'); }
    },
    state: () => ({ build, selectedFrame: frame, height, reference, fixedHeight, visible: true, mapReady: true, expired: false, mapFailed: false, aborted: false }),
    shownHour: () => shownHour,
    replacementFailed: () => failed
  });
  opened.push(session);
  return {
    session, centre, buildA, buildB, framesA, framesB, statuses, fields, modes, displayed, grounds, stepped, clear, prepared, install, pointWind,
    setBuild: (value: typeof buildA) => { build = value; }, setFrame: (value: string) => { frame = value; },
    setDisplayed: (value: typeof shownHour) => { shownHour = value; }, setFailed: (value: boolean) => { failed = value; },
    setHeight: (value: WindHeight) => { height = value; }, setReference: (value: WindReference) => { reference = value; }, setFixedHeight: (value: number | undefined) => { fixedHeight = value; },
    setBounds: (value: typeof bounds) => { bounds = value; }, setZoom: (value: number) => { zoom = value; }
  };
}

/** Polls every millisecond (the default 50 ms interval dominated this file's run time) for up to 5 s. */
const until = (check: () => void, interval = 1) => vi.waitFor(check, { interval, timeout: 5_000 });
function show(test: ReturnType<typeof harness>) {
  test.setDisplayed({ build: test.buildA, frame: test.framesA[0]!.id });
  test.session.reconcile();
}
/** Shows the first hour on a fake clock and passes the warm dwell. */
async function dwell(test: ReturnType<typeof harness>) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  show(test);
  await vi.advanceTimersByTimeAsync(600);
}
async function ready(test: ReturnType<typeof harness>, interval?: number) {
  test.session.update();
  await until(() => expect(test.session.current).not.toBeNull(), interval);
  await until(() => expect(test.statuses.at(-1)).toBe('ready'), interval);
}

function drawMap() {
  return {
    on: vi.fn(), off: vi.fn(), addControl: vi.fn(), hasControl: () => true, removeControl: vi.fn(),
    getLayer: vi.fn(), getZoom: () => 5, getCenter: () => ({ lng: 45 }),
    getBounds: () => ({ getWest: () => 44, getEast: () => 46, getSouth: () => 39, getNorth: () => 41 })
  };
}

describe('wind session acquisition and presentation status', () => {
  it('distinguishes hidden barbs from an empty field and recovers on pan', async () => {
    const map = drawMap(), overlay = new WindOverlay(map as never), test = harness(5, undefined, overlay);
    opened.push(overlay);
    const { props } = map.addControl.mock.calls[0]![0];
    const barbs = (peeking: boolean) => overlay.update({ windStyle: 'barbs', windVisible: true, windPaused: false, units: 'metric', theme: 'stone', peeking } as never);
    const pan = (west: number) => {
      map.getBounds = () => ({ getWest: () => west, getEast: () => west + 2, getSouth: () => 39, getNorth: () => 41 });
      map.on.mock.calls.find(([event]) => event === 'moveend')![1]();
      props.onAfterRender();
    };
    wind.sampleStatus = 'unavailable';
    barbs(false);
    test.session.update();
    show(test);
    await until(() => expect(test.session.installed).not.toBeNull());
    props.onAfterRender();
    expect(overlay.renderState).toMatchObject({ empty: true, generation: 0 });
    expect(test.statuses.at(-1)).toBe('unavailable');
    expect(test.session.displayed).toBe(false);
    barbs(true);
    props.onAfterRender();
    expect(overlay.renderState).toMatchObject({ empty: false, failed: false, generation: 0 });
    expect(test.session.displayed).toBe(false);
    barbs(false);
    expect(test.statuses.at(-1)).toBe('unavailable');
    wind.sampleStatus = 'valid';
    pan(45);
    expect(test.statuses.at(-1)).toBe('ready');
    expect(test.session.displayed).toBe(true);
    wind.sampleStatus = 'unavailable';
    pan(46);
    expect(test.statuses.at(-1)).toBe('unavailable');
    expect(test.session.displayed).toBe(false);
  });

  it('keeps a cached hour busy until its own wind draw, including the reverse step', async () => {
    const map = drawMap(), overlay = new WindOverlay(map as never), test = harness(5, undefined, overlay);
    opened.push(overlay);
    const { props } = map.addControl.mock.calls[0]![0];
    const frames = test.framesA.slice(0, 2).map(frame => frame.id);
    test.session.update();
    show(test);
    await until(() => expect(frames.every(frame => test.session.ready.get(frame)?.has('surface'))).toBe(true));
    props.onAfterRender();
    expect(test.statuses.at(-1)).toBe('ready');
    for (const frame of [frames[1]!, frames[0]!]) {
      const target = { build: test.buildA, frame };
      test.setFrame(frame);
      test.session.update();
      expect(test.session.canShow(target)).toBe(true);
      test.setDisplayed(target);
      test.session.showHour(target);
      expect(test.statuses.at(-1)).toBe('loading');
      expect(test.session.displayed).toBe(false);
      props.onAfterRender();
      expect(test.statuses.at(-1)).toBe('ready');
      expect(test.session.installed?.frame).toBe(frame);
    }
  });

  it('waits for a mounted wind draw and recovers after mount and draw failures', async () => {
    const mark = vi.spyOn(performance, 'mark');
    const painted = () => mark.mock.calls.filter(([name]) => name === 'av:painted');
    const map = drawMap();
    map.addControl.mockImplementation(() => { throw new Error('mount'); });
    const overlay = new WindOverlay(map as never), test = harness(5, undefined, overlay);
    opened.push(overlay);
    const restore = map.on.mock.calls.find(([event]) => event === 'style.load')![1];
    const check = (status: WindStatus, paints: number) => {
      expect(test.statuses.at(-1)).toBe(status);
      expect(test.displayed.at(-1)).toBe(status === 'ready');
      expect(test.session.displayed).toBe(status === 'ready');
      expect(painted()).toHaveLength(paints);
    };
    try {
      test.session.update();
      show(test);
      await until(() => expect(test.session.installed).not.toBeNull());
      expect(map.addControl).toHaveBeenCalledTimes(2);
      check('unavailable', 0);
      map.addControl.mockReset();
      restore();
      check('loading', 0);
      const { props } = map.addControl.mock.calls[0]![0];
      props.onError(new Error('draw'));
      props.onAfterRender();
      expect(overlay.renderState.generation).toBe(0);
      check('unavailable', 0);
      restore();
      props.onAfterRender();
      props.onAfterRender();
      check('ready', 1);
      expect(painted()[0]![1]?.detail).toMatchObject({ frame: test.framesA[0]!.id, layer: 'wind', buildId: test.buildA.manifest.buildId });
      props.onError(new Error('lost'));
      check('unavailable', 1);
      test.session.clear();
      restore();
      props.onAfterRender();
      expect(painted()).toHaveLength(1);
    } finally { mark.mockRestore(); }
  });

  it('reports ready after the raster catches up', async () => {
    const test = harness();
    await ready(test);
    show(test);
    expect(test.statuses.at(-1)).toBe('ready');
    expect(test.fields.at(-1)).toBe('surface');
  });

  it('loads background hours from the overview while the build\'s detail is missing, and the shown hour as before', async () => {
    const test = harness();
    wind.detailMissing = true;
    await ready(test);
    await until(() => expect(wind.overviews.size).toBeGreaterThan(1));
    const [shown, ...others] = [...wind.overviews];
    expect(shown).toEqual([test.framesA[0]!.id, false]);
    expect(others.every(([, overview]) => overview)).toBe(true);
    expect(wind.detailChecked.length).toBeGreaterThan(0);
    expect(wind.detailChecked.every(id => id === test.buildA.manifest.buildId)).toBe(true);
  });

  it('keeps a retained source usable after raster replacement recovers', async () => {
    const test = harness();
    await ready(test);
    test.setDisplayed({ build: test.buildA, frame: test.framesA[1]!.id });
    test.setFailed(true);
    test.session.reconcile();
    expect(test.statuses.at(-1)).toBe('unavailable');
    test.setFailed(false);
    show(test);
    expect(test.statuses.at(-1)).toBe('ready');
    expect(test.fields.at(-1)).toBe('surface');
  });

  it('rebuilds the installed field when the selected height changes', async () => {
    const test = harness();
    await ready(test);
    show(test);
    test.setHeight(1000);
    test.session.heightChanged('surface');
    await until(() => expect(test.fields.at(-1)).toBe(1000));
    expect(test.modes.at(-1)).toBe('replace');
  });

  it('warms the heights next to the one on screen once the pilot dwells, and stops when the hour changes', async () => {
    const test = harness();
    test.setHeight(500);
    await ready(test);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    show(test);
    await vi.advanceTimersByTimeAsync(599);
    expect(wind.warmed).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    // One stop either side, then Top of lift and Surface; the ones already prepared are kept first.
    await until(() => expect(wind.warmed.map(item => item.height)).toEqual([750, 250, 'lift', 'surface']));
    expect(wind.sources[0]!.keepHeights).toHaveBeenCalledWith([750, 250, 'lift', 'surface'], 'agl');
    expect(wind.warmed.every(item => item.frame === test.framesA[0]!.id && !item.signal.aborted)).toBe(true);
    test.setFrame(test.framesA[1]!.id);
    test.session.update();
    expect(wind.warmed.every(item => item.signal.aborted)).toBe(true);
  });

  it('warms on after a small pan whose finer reload is not adopted', async () => {
    wind.stride = 2;
    const test = harness();
    test.setHeight(500);
    await ready(test);
    let open!: () => void;
    wind.gate = new Promise<void>(resolve => { open = resolve; });
    await dwell(test);
    await until(() => expect(wind.warmed).toHaveLength(1), 5);
    test.setBounds({ west: 44.28, east: 44.72, south: 40.11, north: 40.29 });
    test.session.update();
    wind.gate = null; open();
    await vi.advanceTimersByTimeAsync(600);
    await until(() => expect(wind.warmed.map(item => item.height)).toEqual([750, 750, 250, 'lift', 'surface']), 5);
  });

  it('stops warming when a pan parks the job on screen', async () => {
    const test = harness();
    test.setHeight(500);
    await ready(test);
    wind.gate = new Promise<void>(() => {});
    await dwell(test);
    await until(() => expect(wind.warmed).toHaveLength(1));
    test.setBounds({ west: 10, east: 10.4, south: 10, north: 10.2 });
    test.session.update();
    expect(wind.warmed[0]!.signal.aborted).toBe(true);
  });

  it.each([
    [500, 500, 'agl', [750, 250, 'lift', 'surface']],
    [20, 20, 'agl', [100, 'lift', 'surface']],
    [4000, 4000, 'agl', [3000, 'lift', 'surface']],
    ['surface', 1000, 'agl', [1000, 'lift', 1500, 750]],
    ['lift', 20, 'agl', [20, 'surface', 100]],
    ['lift', undefined, 'agl', ['surface']],
    [100, 100, 'msl', [250, 'lift', 'surface']],
    [3500, 3500, 'msl', [4500, 3000, 'lift', 'surface']],
    [5500, 5500, 'msl', [4500, 'lift', 'surface']],
    ['surface', 3500, 'msl', [3500, 'lift', 4500, 3000]]
  ] as const)('warms from %s (slider %s %s) in the order of the likely next switch', async (height, fixed, reference, order) => {
    const test = harness();
    test.setHeight(height); test.setFixedHeight(fixed); test.setReference(reference);
    await ready(test);
    await dwell(test);
    await until(() => expect(wind.warmed.map(item => item.height)).toEqual(order));
    expect(wind.warmed.every(item => item.reference === reference)).toBe(true);
  });

  it('restarts the dwell at a new height and stops warming the old height\'s neighbours', async () => {
    const test = harness();
    test.setHeight(500);
    await ready(test);
    let open!: () => void;
    wind.gate = new Promise<void>(resolve => { open = resolve; });
    await dwell(test);
    await until(() => expect(wind.warmed.map(item => item.height)).toEqual([750]));
    test.setHeight(1000);
    test.session.heightChanged(500);
    await until(() => expect(test.fields.at(-1)).toBe(1000));
    await vi.advanceTimersByTimeAsync(600);
    // The fill in flight keeps going; the rest of 500 m's list does not.
    expect(wind.warmed[0]!.signal.aborted).toBe(false);
    wind.gate = null; open();
    await until(() => expect(wind.warmed.map(item => item.height)).toEqual([750, 1500, 750, 'lift', 'surface']));
  });

  it('keeps the hour\'s field from the earlier view when the new view\'s request fails', async () => {
    const test = harness();
    await ready(test);
    show(test);
    test.setBounds({ west: -10, east: 10, south: 30, north: 45 });
    wind.status = 'unavailable';
    test.session.update();
    await until(() => expect(test.statuses.at(-1)).toBe('unavailable'));
    test.session.showHour({ build: test.buildA, frame: test.framesA[0]!.id });
    expect(test.clear).not.toHaveBeenCalled();
    expect(test.session.installed?.frame).toBe(test.framesA[0]!.id);
  });

  it('keeps the field on screen through a second pan that parks a newer, unshown field of the same hour', async () => {
    const test = harness();
    await ready(test);
    show(test);
    const shown = test.session.installed?.source;
    // The first pan's field loads while the clock is still revealing, so it never shows.
    test.setDisplayed(null);
    test.setBounds({ west: -10, east: 10, south: 30, north: 45 });
    test.session.update();
    await until(() => expect(test.session.current?.source).not.toBe(shown));
    test.setBounds({ west: 60, east: 80, south: 30, north: 45 });
    test.session.update();
    expect(test.clear).not.toHaveBeenCalled();
    expect(test.session.installed?.source).toBe(shown);
    show(test);
    await until(() => expect(test.session.installed?.source).not.toBe(shown));
    expect(test.session.displayed).toBe(true);
  });

  it('frees an off-screen parked hour before the one on screen when the new view hits the memory cap', async () => {
    const test = harness(5, 3);
    await ready(test);
    show(test);
    await until(() => expect(test.session.ready.size).toBeGreaterThan(1));
    const shown = test.session.installed?.source;
    const offscreen = wind.sources.find(source => source.frame === test.framesA[1]!.id && source !== (shown as unknown))!;
    wind.capacity.add(test.framesA[0]!.id);
    wind.bytes = 4096;
    test.setBounds({ west: -10, east: 10, south: 30, north: 45 });
    test.session.update();
    await until(() => expect(offscreen.dispose).toHaveBeenCalled());
    expect(test.clear).not.toHaveBeenCalled();
    expect(test.session.installed?.source).toBe(shown);
  });

  it('keeps the new view\'s field of the selected hour when a neighbour hits the memory cap before it shows', async () => {
    const test = harness(5, 3);
    const [selectedHour, neighbour] = [test.framesA[0]!.id, test.framesA[1]!.id];
    let open = () => {}, gate = new Promise<void>(resolve => { open = resolve; });
    wind.loadGate = frame => frame === selectedHour ? null : frame === neighbour ? gate : new Promise<void>(() => {});
    await ready(test);
    show(test);
    const shown = test.session.installed?.source;
    test.setDisplayed(null);
    gate = new Promise<void>(resolve => { open = resolve; });
    test.setBounds({ west: -10, east: 10, south: 30, north: 45 });
    test.session.update();
    await until(() => expect(test.session.current?.source).not.toBe(shown));
    const fresh = test.session.current!.source;
    wind.capacity.add(neighbour);
    wind.bytes = 4096;
    open();
    await until(() => expect(wind.loads.filter(frame => frame === neighbour)).toHaveLength(2));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(test.session.current?.source).toBe(fresh);
  });

  it('reports unavailable when a replacement request fails, and clears once the clock reaches the failed hour', async () => {
    const test = harness();
    await ready(test);
    show(test);
    test.setFrame(test.framesA[1]!.id);
    test.setBounds({ west: -10, east: 10, south: 30, north: 45 });
    wind.status = 'unavailable';
    test.session.update();
    await until(() => expect(test.statuses.at(-1)).toBe('unavailable'));
    // The previous hour's field stays until the clock moves to the failed hour.
    test.session.showHour({ build: test.buildA, frame: test.framesA[1]!.id });
    expect(test.clear).toHaveBeenCalled();
    expect(test.displayed.at(-1)).toBe(false);
  });

  it('does not install a new model field over the previous model raster', async () => {
    const test = harness();
    await ready(test);
    show(test);
    const before = test.fields.length;
    test.setBuild(test.buildB);
    test.setFrame(test.framesB[0]!.id);
    test.setDisplayed({ build: test.buildA, frame: test.framesA[0]!.id });
    test.session.update();
    await until(() => expect(test.session.current?.build).toBe(test.buildB));
    test.session.reconcile();
    expect(test.fields.length).toBe(before);
    expect(test.statuses.at(-1)).toBe('ready');
    test.setDisplayed({ build: test.buildB, frame: test.framesB[0]!.id });
    test.session.reconcile();
    expect(test.fields.length).toBeGreaterThan(before);
    expect(test.statuses.at(-1)).toBe('ready');
  });
});

describe('wind warming recovery', () => {
  it('advances past an unavailable nearest frame on the next update', async () => {
    const test = harness();
    await ready(test);
    wind.unavailable.add(test.framesA[1]!.id);
    test.session.update();
    await until(() => expect(wind.loads).toContain(test.framesA[1]!.id));
    await until(() => expect(wind.loads).toContain(test.framesA[2]!.id));
    expect(test.statuses.at(-1)).toBe('ready');
  });

  it('retries an unavailable time after an explicit clear and replan', async () => {
    const test = harness();
    await ready(test);
    wind.unavailable.add(test.framesA[1]!.id);
    test.session.update();
    await until(() => expect(wind.loads).toContain(test.framesA[1]!.id));
    await until(() => expect(wind.loads).toContain(test.framesA[2]!.id));
    wind.unavailable.delete(test.framesA[1]!.id);
    test.session.clear();
    test.session.update();
    await until(() => expect(wind.loads.filter(frame => frame === test.framesA[1]!.id).length).toBeGreaterThanOrEqual(2));
  });

  it('retries after four failures and reaches ready once the connection recovers', async () => {
    vi.useFakeTimers();
    try {
      const test = harness();
      const frame = test.framesA[0]!.id;
      wind.status = 'unavailable';
      test.setDisplayed({ build: test.buildA, frame });
      test.session.update();
      await vi.advanceTimersByTimeAsync(100_000);
      expect(test.session.failed.get(frame)).toEqual({ attempts: 4, retryAt: null });
      expect(wind.loads.filter(f => f === frame)).toHaveLength(4);
      expect(test.statuses.at(-1)).toBe('unavailable');

      // Exhausted failures stay quiet until recovery.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(wind.loads.filter(f => f === frame)).toHaveLength(4);

      // Recovery via retry() clears failures, loads again, and installs ready.
      expect(test.session.retryable).toBe(true);
      wind.status = 'ready';
      expect(test.session.retry()).toBe(true);
      await vi.advanceTimersByTimeAsync(10);
      expect(wind.loads.filter(f => f === frame)).toHaveLength(5);
      expect(test.session.failed.size).toBe(0);
      expect(test.statuses.at(-1)).toBe('ready');

      // No-op when nothing failed.
      expect(test.session.retryable).toBe(false);
      expect(test.session.retry()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps four attempts 30 s apart per recovery when retries keep failing', async () => {
    vi.useFakeTimers();
    try {
      const test = harness();
      const frame = test.framesA[0]!.id;
      wind.status = 'unavailable';
      test.setDisplayed({ build: test.buildA, frame });
      test.session.update();
      await vi.advanceTimersByTimeAsync(100_000);
      expect(wind.loads.filter(f => f === frame)).toHaveLength(4);

      expect(test.session.retry()).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(wind.loads.filter(f => f === frame)).toHaveLength(5);
      expect(test.session.failed.get(frame)?.attempts).toBe(1);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(wind.loads.filter(f => f === frame)).toHaveLength(5);
      await vi.advanceTimersByTimeAsync(1);
      expect(wind.loads.filter(f => f === frame)).toHaveLength(6);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(wind.loads.filter(f => f === frame)).toHaveLength(8);
      expect(test.session.failed.get(frame)).toEqual({ attempts: 4, retryAt: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it('retry() clears a failed display and a failed wind-aloft load', async () => {
    const test = harness(5);
    const frame = test.framesA[0]!.id;
    wind.overview = true;
    test.setDisplayed({ build: test.buildA, frame });
    test.install.mockImplementationOnce(() => { throw new Error('webgl lost'); });
    test.session.update();
    await until(() => expect(test.statuses.at(-1)).toBe('unavailable'));

    expect(test.session.retryable).toBe(true);
    expect(test.session.retry()).toBe(true);
    await until(() => expect(test.statuses.at(-1)).toBe('ready'));

    const source = wind.sources.find(s => s.frame === frame)!;
    source.loadHeight.mockRejectedValue(new Error('503'));
    test.setZoom(6);
    test.session.update();
    await until(() => expect(source.loadHeight).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 10));
    const callsAfterFail = source.loadHeight.mock.calls.length;
    test.session.reconcile();
    expect(source.loadHeight).toHaveBeenCalledTimes(callsAfterFail);

    source.loadHeight.mockResolvedValue(undefined);
    expect(test.session.retryable).toBe(true);
    expect(test.session.retry()).toBe(true);
    expect(source.loadHeight).toHaveBeenCalledTimes(callsAfterFail + 1);
  });
});

it('installs the prepared lattice in the same operation as the fallback field', async () => {
  const test = harness();
  await ready(test);
  show(test);
  expect(test.install).toHaveBeenCalled();
  expect(test.install.mock.calls.at(-1)![1]).toMatchObject({ height: 'surface', size: 1 });
  expect(test.prepared).not.toHaveBeenCalled();
});

it('reports the installed height rather than the pending intent', async () => {
  const test = harness();
  await ready(test);
  show(test);
  test.setHeight(1000);
  expect(test.session.installed).toMatchObject({ frame: test.framesA[0]!.id, height: 'surface' });
  test.session.heightChanged('surface');
  await until(() => expect(test.session.installed).toMatchObject({ height: 1000 }));
});

it('prepares every retained time for a changed height without another acquisition', async () => {
  const test = harness();
  await ready(test, 50);
  await until(() => expect(test.session.preparation.ready).toBe(test.session.preparation.admitted), 50);
  const loads = wind.loads.length;
  test.setHeight(500);
  test.session.heightChanged('surface');
  await until(() => expect(test.session.preparation.ready).toBe(test.session.preparation.admitted), 50);
  expect(wind.sources.every(source => source.prepared.has('agl:500'))).toBe(true);
  expect(wind.loads.length).toBe(loads);
});

it('rebuilds numeric wind when switching AGL <-> MSL at the same numeric value, while keeping surface and lift shared', async () => {
  const test = harness();
  test.setHeight(1000);
  await ready(test);
  show(test);
  expect(test.session.installed).toMatchObject({ height: 1000, reference: 'agl' });
  expect(test.install.mock.calls.at(-1)![1]).toMatchObject({ key: 'prepared:agl:1000' });

  // Switching to MSL at the same numeric 1000 m must rebuild and install `msl:1000`, never reuse `agl:1000`.
  test.setReference('msl');
  test.session.heightChanged(1000, 'agl');
  await until(() => expect(test.session.installed).toMatchObject({ height: 1000, reference: 'msl' }));
  expect(test.install.mock.calls.at(-1)![1]).toMatchObject({ key: 'prepared:msl:1000' });

  // Switching to `'surface'` and toggling reference back to `'agl'` shares `'surface'` without reinstalling.
  test.setHeight('surface');
  test.session.heightChanged(1000, 'msl');
  await until(() => expect(test.session.installed).toMatchObject({ height: 'surface' }));
  const installsOnSurface = test.install.mock.calls.length;
  test.setReference('agl');
  test.session.heightChanged('surface', 'msl');
  expect(test.install.mock.calls.length).toBe(installsOnSurface);
});

it('reports below-terrain when a numeric MSL height is below ground across the camera, while lift no-lift stays ready', async () => {
  const test = harness();
  test.setReference('msl');
  test.setHeight(1000);
  wind.sampleStatus = 'no-lift';
  test.session.update();
  await until(() => expect(test.session.current).not.toBeNull());
  show(test);
  await until(() => expect(test.statuses.at(-1)).toBe('below-terrain'));

  test.setHeight('lift');
  test.session.heightChanged(1000, 'msl');
  await until(() => expect(test.statuses.at(-1)).toBe('ready'));

  // Antimeridian world-copy wrap: when grid.bounds is in [176.5, 182.5] (+179.5° center) and camera wraps to [-180.8, -177.8]
  // (-179.3° center) with visible wind texels (alpha = 255) while sparse point probes return 'no-lift', cameraBelowTerrain finds
  // the visible texels and stays 'ready'.
  const wrap = harness();
  (wrap.buildA.manifest.descriptors as { bounds: [number, number, number, number] }).bounds = [-180, -85, 180, 85];
  wrap.setReference('msl');
  wrap.setHeight(1000);
  wrap.setBounds({ west: 179.2, east: -177.8, south: -19, north: -11 });
  wind.sampleStatus = 'valid';
  await ready(wrap);
  wind.sampleStatus = 'no-lift';
  for (const s of wind.sources) {
    s.prepare.mockImplementation((h: WindHeight, _sz?: number, r: WindReference = 'agl') => ({
      bounds: [176.5, -20, 182.5, -10] as [number, number, number, number],
      data: new Uint8Array([128, 128, 0, 255]),
      size: 1,
      height: h,
      key: `prepared:${keyOf(h, r)}`
    }));
  }
  show(wrap);
  expect(wrap.statuses.at(-1)).toBe('ready');
});

it('prefetches and retains 750 m overview wind alongside surface when launches are active (z >= 6)', async () => {
  wind.overview = true;
  const test = harness(5);
  await ready(test);
  show(test);
  const first = wind.sources[0]!;
  expect(first.loadHeight).not.toHaveBeenCalled();
  // Zooming to z6 activates launches: 750 m overview prefetches without evicting surface and notifies pointWind.
  const callsBefore = test.pointWind.mock.calls.length;
  test.setZoom(6);
  test.session.update();
  await until(() => expect(first.loadHeight).toHaveBeenCalledWith(750, undefined, false, 'agl'));
  await until(() => expect(test.pointWind.mock.calls.length).toBeGreaterThan(callsBefore));
  expect(first.heights.has('surface')).toBe(true);
  expect(first.heights.has('agl:750')).toBe(true);
  // Stepping to the next hour at z >= 6 retains 750 m AGL on the left-behind overview source, even when reference is MSL.
  test.setReference('msl');
  test.setHeight(2500);
  test.session.heightChanged('surface', 'agl');
  await until(() => expect(first.heights.has('msl:2500')).toBe(true));
  test.setFrame(test.framesA[1]!.id);
  test.session.update();
  expect(first.trimHeights).toHaveBeenCalledWith(2500, 750, 'msl', 'agl');
  expect(first.heights.has('agl:750')).toBe(true);
});

it('retains 750 m AGL on the installed job during capacity trimHistory at z >= 6', async () => {
  wind.overview = true;
  const test = harness(6, 4);
  const ids = test.framesA.map(frame => frame.id);
  await ready(test);
  show(test);
  const first = wind.sources.find(source => source.frame === ids[0])!;
  await until(() => expect(first.heights.has('agl:750')).toBe(true));

  // Trigger capacity pressure on another frame so trimHistory runs while `first` is installed at z >= 6.
  wind.capacity.add(ids[3]!);
  test.setFrame(ids[3]!);
  test.session.update();
  await until(() => expect(first.trimHeights).toHaveBeenCalledWith('surface', 750, 'agl', 'agl', true));
  expect(first.heights.has('agl:750')).toBe(true);
  wind.capacity.delete(ids[3]!);
});

it('does not retry a rejected 750 m overview prefetch across subsequent reconcile/update calls on the same job', async () => {
  wind.overview = true;
  const test = harness(5);
  await ready(test);
  show(test);
  const first = wind.sources[0]!;
  first.loadHeight.mockRejectedValueOnce(new Error('offline miss'));
  test.setZoom(6);
  test.session.update();
  await until(() => expect(first.loadHeight).toHaveBeenCalledTimes(1));
  await Promise.resolve();
  test.session.reconcile();
  test.session.update();
  await Promise.resolve();
  expect(first.loadHeight).toHaveBeenCalledTimes(1);
});

describe('wind horizon capping on Save-Data and 2G', () => {
  const stubConnection = (init: { saveData?: boolean; effectiveType?: string }) => {
    const connection = Object.assign(new EventTarget(), { saveData: false, effectiveType: '4g', ...init });
    vi.stubGlobal('navigator', { connection });
    return connection;
  };

  it.each([
    { label: 'Save-Data', init: { saveData: true, effectiveType: '4g' } },
    { label: '2G', init: { saveData: false, effectiveType: '2g' } }
  ])('caps background acquisition and preparation to intent.near on $label while preserving foreground jump, aloft prefetch, and distant eviction', async ({ init }) => {
    stubConnection(init);
    wind.overview = true;
    const test = harness(6, 40);
    const ids = test.framesA.map(frame => frame.id);
    const intent = frameIntent(ids, ids[0]!, 1, [ids[12]!, ids[24]!], true);
    expect(intent.near).toBe(2);
    test.session.preferFrames(intent.frames, intent.near);
    await ready(test);
    show(test);

    await until(() => expect(test.session.preparation).toMatchObject({ promised: 2, admitted: 2, ready: 2, limited: false }));
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(new Set(wind.loads)).toEqual(new Set(ids.slice(0, 2)));
    expect(wind.sources.every(source => source.horizon === 2)).toBe(true);
    expect(test.session.horizonFrames).toEqual(ids.slice(0, 2));

    // Guardrail: ensureAloft() still prefetches 750 m AGL on the installed selected hour at z >= 6.
    const first = wind.sources.find(source => source.frame === ids[0])!;
    await until(() => expect(first.loadHeight).toHaveBeenCalledWith(750, undefined, false, 'agl'));

    // Step to frame 1 so frame 0 is no longer the installed job, then jump to frame 25 and hit capacity:
    // full-horizon ordered() eviction removes the furthest resident frame (frame 0) first.
    const stepIntent = frameIntent(ids, ids[1]!, 1, [], true);
    test.setFrame(ids[1]!);
    test.setDisplayed({ build: test.buildA, frame: ids[1]! });
    test.session.preferFrames(stepIntent.frames, stepIntent.near);
    test.session.update();
    await until(() => expect(test.session.installed).toMatchObject({ frame: ids[1]!, height: 'surface' }));
    await until(() => expect(test.session.ready.has(ids[2]!)).toBe(true));

    const jumpIntent = frameIntent(ids, ids[25]!, 1, [], true);
    wind.bytes = 4096;
    wind.capacity.add(ids[25]!);
    test.setFrame(ids[25]!);
    test.setDisplayed({ build: test.buildA, frame: ids[25]! });
    test.session.preferFrames(jumpIntent.frames, jumpIntent.near);
    test.session.update();
    await until(() => expect(first.dispose).toHaveBeenCalled());
    expect(test.session.ready.has(ids[0]!)).toBe(false);
    expect(test.session.ready.has(ids[1]!)).toBe(true);
    expect(test.session.ready.has(ids[2]!)).toBe(true);

    wind.capacity.delete(ids[25]!);
    await until(() => expect(test.session.installed).toMatchObject({ frame: ids[25]!, height: 'surface' }));
    await until(() => expect(test.session.ready.has(ids[26]!)).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(test.session.horizonFrames).toEqual([ids[25]!, ids[26]!]);
    expect(test.session.preparation.promised).toBe(2);
    expect(wind.loads).not.toContain(ids[27]!);
  });

  it('warms the bounded intent on 4G and aborts or resumes background speculation when navigator.connection changes', async () => {
    const connection = stubConnection({ saveData: false, effectiveType: '4g' });
    const test = harness(5, 40);
    const ids = test.framesA.map(frame => frame.id);
    const intent = frameIntent(ids, ids[0]!, 1, [ids[12]!, ids[24]!], false, true);
    const expectedCount = intent.near;
    test.session.preferFrames(intent.frames, intent.near);
    await ready(test);

    await until(() => expect(test.session.preparation).toMatchObject({ promised: expectedCount, ready: expectedCount, limited: false }));
    expect(new Set(wind.loads).size).toBe(expectedCount);
    expect(wind.sources[0]!.horizon).toBe(intent.frames.length);

    // Start fresh constrained, settle at 2 frames, then switch to 4G and watch the intent frames warm.
    test.session.destroy();
    wind.sources.length = 0; wind.loads.length = 0;
    connection.saveData = true;
    const toggled = harness(5, 40);
    const ids2 = toggled.framesA.map(frame => frame.id);
    const constrainedIntent = frameIntent(ids2, ids2[0]!, 1, [], true, true);
    const resumed = frameIntent(ids2, ids2[0]!, 1, [], false, true);
    toggled.session.preferFrames(constrainedIntent.frames, constrainedIntent.near);
    await ready(toggled);
    await until(() => expect(toggled.session.preparation).toMatchObject({ promised: 2, ready: 2, limited: false }));

    // Hold distant frames in-flight so we can verify toggling back to 2G aborts them.
    const releases = new Map<string, () => void>();
    wind.loadGate = frame => frame === ids2[0] || frame === ids2[1] ? null : new Promise<void>(resolve => { releases.set(frame, resolve); });

    connection.saveData = false;
    connection.effectiveType = '4g';
    connection.dispatchEvent(new Event('change'));
    toggled.session.preferFrames(resumed.frames, resumed.near);
    await until(() => expect(releases.size).toBe(1));
    expect(toggled.session.preparation.promised).toBe(resumed.near);

    // Enter 2G while distant loads are in flight: they must abort immediately.
    const distantSources = wind.sources.filter(source => source.frame !== ids2[0] && source.frame !== ids2[1]);
    connection.effectiveType = '2g';
    connection.dispatchEvent(new Event('change'));
    expect(toggled.session.preparation.promised).toBe(2);
    expect(distantSources.length).toBeGreaterThan(0);
    expect(distantSources.every(source => source.signal?.aborted)).toBe(true);
    for (const release of releases.values()) release();

    // Return to 4G without gating: all intent frames finish warming.
    wind.loadGate = null;
    connection.effectiveType = '4g';
    connection.dispatchEvent(new Event('change'));
    await until(() => expect(toggled.session.preparation).toMatchObject({ promised: resumed.near, ready: resumed.near, limited: false }));
  });

  it('keeps the full tile plan while limiting off-Wi-Fi warming to neighbours and tomorrow', async () => {
    // Off Wi-Fi: bounded intent (~14 frames) is passed as horizon instead of 72.
    vi.stubGlobal('navigator', { connection: { type: 'cellular', effectiveType: '4g', saveData: false } });
    const off = harness(11, 72);
    const ids = off.framesA.map(frame => frame.id);
    const offIntent = frameIntent(ids, ids[30]!, 1, [ids[6]!, ids[54]!], false, true);
    off.setFrame(ids[30]!);
    off.session.preferFrames(offIntent.frames, offIntent.near);
    await ready(off);
    await until(() => expect(off.session.preparation).toMatchObject({ promised: 5, ready: 5, limited: false }));
    expect(wind.loads).toEqual([ids[30], ids[31], ids[29], ids[32], ids[54]]);
    expect(wind.sources.every(source => source.horizon === offIntent.frames.length)).toBe(true);
    expect(offIntent.frames.length).toBeLessThanOrEqual(16);
    off.session.destroy();

    // On Wi-Fi: bounded Wi-Fi intent (<= 32 frames) is passed as horizon instead of 72.
    wind.sources.length = 0; wind.loads.length = 0;
    vi.stubGlobal('navigator', { connection: { type: 'wifi', effectiveType: '4g', saveData: false } });
    const wifi = harness(11, 72);
    const wifiIds = wifi.framesA.map(frame => frame.id);
    const wifiIntent = frameIntent(wifiIds, wifiIds[30]!, 1, [wifiIds[6]!, wifiIds[54]!, wifiIds[66]!], false, false);
    wifi.setFrame(wifiIds[30]!);
    wifi.session.preferFrames(wifiIntent.frames, wifiIntent.near);
    await ready(wifi);
    await until(() => expect(wifi.session.preparation).toMatchObject({ promised: wifiIntent.frames.length, ready: wifiIntent.frames.length, limited: false }));
    expect(wind.sources.every(source => source.horizon === wifiIntent.frames.length)).toBe(true);
    expect(wifiIntent.frames.length).toBeLessThanOrEqual(32);
    expect(new Set(wind.loads).size).toBe(wifiIntent.frames.length);
  });

  it('deduplicates unknown/duplicate preferred frames and uses expected off-Wi-Fi horizon before preferFrames arrives', async () => {
    // Off Wi-Fi before preferFrames arrives: selected loads with OFF_WIFI_HORIZON_FRAMES (15), not 1 or 72.
    const connection = Object.assign(new EventTarget(), { type: 'cellular', effectiveType: '4g', saveData: false });
    vi.stubGlobal('navigator', { connection });
    const test = harness(11, 72);
    const ids = test.framesA.map(frame => frame.id);
    await ready(test);
    expect(wind.sources[0]!.horizon).toBe(15);
    expect(test.session.horizonFrames).toEqual([ids[0]!]);

    // Unknown and duplicate IDs in preferred must not leak extra byDistance frames into allowedFrames().
    test.session.preferFrames([ids[0]!, ids[1]!, ids[1]!, 'missing-a', 'missing-b', ids[2]!]);
    await until(() => expect(test.session.preparation).toMatchObject({ promised: 3, ready: 3, limited: false }));
    expect(test.session.horizonFrames).toEqual([ids[0]!, ids[1]!, ids[2]!]);
    expect(new Set(wind.loads)).toEqual(new Set([ids[0]!, ids[1]!, ids[2]!]));
  });

  it('prunes in-flight background loads when switching from Wi-Fi to cellular 4G', async () => {
    const connection = Object.assign(new EventTarget(), { type: 'wifi', effectiveType: '4g', saveData: false });
    vi.stubGlobal('navigator', { connection });
    const test = harness(11, 72);
    const ids = test.framesA.map(frame => frame.id);
    const releases = new Map<string, () => void>();
    wind.loadGate = frame => frame === ids[0] ? null : new Promise<void>(resolve => { releases.set(frame, resolve); });

    await ready(test);
    await until(() => expect(releases.size).toBe(6));
    const inflight = wind.sources.filter(source => source.frame !== ids[0]);

    // Switch Wi-Fi -> cellular 4G without preferFrames: horizon drops to 1 and background loads abort.
    connection.type = 'cellular';
    connection.dispatchEvent(new Event('change'));
    expect(test.session.preparation.promised).toBe(1);
    expect(inflight.every(source => source.signal?.aborted)).toBe(true);
    for (const release of releases.values()) release();
  });

  it('publishes view-center ground height in MSL mode, auto-steps underground rungs, and keeps below-terrain above 5,500 m', async () => {
    const test = harness();
    test.setReference('msl');
    test.setHeight(1000);
    wind.groundM = 1480;
    await ready(test);
    expect(test.grounds.at(-1)).toBe(1480);
    expect(test.stepped).toEqual([1500]);

    // Pan settle into higher terrain auto-steps again.
    wind.groundM = 2400;
    test.session.update();
    expect(test.grounds.at(-1)).toBe(2400);
    expect(test.stepped).toEqual([1500, 2500]);

    // Ground above every MSL rung keeps below-terrain without auto-stepping.
    wind.groundM = 5600;
    wind.sampleStatus = 'no-lift';
    test.setDisplayed({ build: test.buildA, frame: test.framesA[0]!.id });
    test.session.update();
    await until(() => expect(test.statuses.at(-1)).toBe('below-terrain'));
    expect(test.stepped).toEqual([1500, 2500]);

    // Switching back to AGL clears groundM.
    test.setReference('agl');
    test.session.update();
    expect(test.grounds.at(-1)).toBeNull();
  });

  it('keeps an MSL stop over the same valley when a tilt shifts the bounds midpoint to a ridge', async () => {
    const test = harness();
    test.setReference('msl');
    test.setHeight(1500);
    wind.groundM = 900;
    await ready(test);
    const source = wind.sources.find(s => s.frame === test.framesA[0]!.id)!;
    source.groundAt.mockImplementation((lat: number) => lat > 40.21 ? 2000 : 900);
    test.setBounds({ west: 44.4, east: 44.6, south: 40.18, north: 40.28 });
    test.session.update();
    expect(source.groundAt).toHaveBeenLastCalledWith(40.2, 44.5);
    expect(test.stepped).toEqual([]);
  });

  it('samples antimeridian-crossing bounds near ±180° instead of 0°', async () => {
    const test = harness();
    test.setReference('msl');
    test.setHeight(1500);
    Object.assign(test.centre, { lng: 180, lat: -16 });
    test.setBounds({ west: 179, east: -179, south: -17, north: -15 });
    wind.groundM = 500;
    await ready(test);
    const source = wind.sources.find(s => s.frame === test.framesA[0]!.id)!;
    const lastCall = source.groundAt.mock.calls.at(-1) as [number, number] | undefined;
    expect(lastCall).toBeDefined();
    expect(lastCall![0]).toBeCloseTo(-16, 4);
    expect(Math.abs(lastCall![1])).toBeCloseTo(180, 4);
  });

  it('syncs groundM and auto-steps when warmTerrain resolves with higher terrain in MSL mode', async () => {
    let release!: () => void;
    wind.overview = true;
    wind.warmTerrainGate = new Promise<void>(resolve => { release = resolve; });
    const test = harness();
    test.setReference('msl');
    test.setHeight(1000);
    test.setDisplayed({ build: test.buildA, frame: test.framesA[0]!.id });
    wind.groundM = null;
    await ready(test);
    expect(test.grounds).toEqual([]);
    expect(test.stepped).toEqual([]);

    wind.groundM = 2200;
    release();
    await until(() => expect(test.grounds.at(-1)).toBe(2200));
    expect(test.stepped).toEqual([2500]);
  });
});
