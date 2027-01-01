import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { ApiClient, PinnedBuild } from '@av/client';
import type { SynopticField } from './synoptic-sampler';

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
const deferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  return { promise: new Promise<T>(r => { resolve = r; }), resolve };
};

const sampler = {
  cache: new Map<string, SynopticField>(),
  loads: new Map<string, Deferred<SynopticField | null | undefined>>(),
  loadNeeds: [] as Array<{ needClouds: boolean; needMslp: boolean }>,
  findCached(build: PinnedBuild, frame: string, _raw: unknown, need: { needClouds: boolean; needMslp: boolean }) {
    // As the sampler: a channel the build doesn't publish isn't needed, and a field serves the channels it evaluated.
    const hit = sampler.cache.get(`${build.manifest.buildId}:${frame}`), layers = build.manifest.layers;
    const clouds = need.needClouds && layers.includes('cloud-cover-total'), mslp = need.needMslp && layers.includes('mslp-hpa');
    return hit && (clouds || mslp) && (!clouds || hit.hasClouds || hit.cloudsEvaluated) && (!mslp || hit.hasMslp || hit.mslpEvaluated) ? hit : null;
  },
  load(build: PinnedBuild, frame: string, _raw?: unknown, need?: { needClouds: boolean; needMslp: boolean }) {
    if (need) sampler.loadNeeds.push(need);
    const d = deferred<SynopticField | null | undefined>();
    sampler.loads.set(`${build.manifest.buildId}:${frame}`, d);
    return d.promise;
  },
  current: null, preferFrames() {}, pauseWarming() {}, warmHorizon() {}, resetActive() {}, dispose() {}
};
const clouds = { painted: [] as string[], ids: [] as string[], visible: false, fade: 1, setFade(fade: number) { this.fade = fade; }, paint(field: SynopticField) { this.painted.push(field.frame); this.ids.push(field.id); }, syncVisibilityAndStyle(_s: unknown, _o: number, visible: boolean) { this.visible = visible; }, relievePressure() { return 0; }, clear() {} };
const isobars = { painted: [] as string[], visible: false, paint(field: SynopticField) { this.painted.push(field.frame); }, syncStyleAndVisibility(_s: unknown, visible: boolean) { this.visible = visible; }, clear() {} };
const rain = {
  cached: new Set<string>(), refreshes: [] as Deferred<boolean>[], visible: false, paused: false, cleared: 0, fill: 1,
  setFill(fill: number) { rain.fill = fill; },
  setPaused(paused: boolean) { rain.paused = paused; },
  tryPaintCached: (build: PinnedBuild, frame: string) => rain.cached.has(`${build.manifest.buildId}:${frame}`),
  refresh() { const d = deferred<boolean>(); rain.refreshes.push(d); return d.promise; },
  findCachedField: () => null, syncStyleAndVisibility(_s: unknown, _o: number, visible: boolean) { rain.visible = visible; },
  repaintCurrent() {}, pauseWarming() {}, warmHorizon() {}, relievePressure() { return 0; }, clear() { rain.cleared++; }, dispose() {}
};

let remapSupported = true;
vi.mock('./remap-support', () => ({ canRemapTiles: () => remapSupported }));
vi.mock('./synoptic-sampler', async importActual => ({ ...await importActual<object>(), SynopticSampler: class { constructor() { return sampler; } } }));
vi.mock('./cloud-layer', () => ({ CLOUD_CANVAS_W: 352, CloudLayerController: class { constructor() { return clouds; } } }));
vi.mock('./isobar-layer', () => ({ IsobarLayerController: class { constructor() { return isobars; } } }));
vi.mock('./rain-layer', () => ({ RainLayerController: class { constructor() { return rain; } } }));

const { SkyComposite } = await import('./sky-composite');
const { DEFAULT_THEME } = await import('../../themes/registry');
const connection = await import('../../platform/connection');

const map = {
  addSource() {}, getStyle() {}, on() {}, off() {}, isMoving: () => false,
  getBounds: () => ({ getWest: () => 40, getEast: () => 50, getSouth: () => 35, getNorth: () => 45 })
} as unknown as MapLibreMap;
const build = (id: string) => ({ manifest: { buildId: id, layers: ['cloud-cover-total', 'mslp-hpa', 'precip-rate'], mapData: { sha256: 'a', bytes: 1 }, surfaces: [{ kind: 'native' }] }, templates: {}, expiresAtMs: Date.now() + 3_600_000 }) as unknown as PinnedBuild;
const field = (buildId: string, frame: string, extra: Partial<SynopticField> = {}) =>
  ({ id: `${buildId}:${frame}`, buildId, frame, hasClouds: true, hasMslp: true, cloudsEvaluated: true, mslpEvaluated: true, ...extra }) as SynopticField;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function create(options: { clouds?: boolean; rain?: boolean; isobars?: boolean; load?: () => Promise<unknown>; warm?: (req: unknown) => Promise<void> } = {}) {
  const statuses: unknown[] = [];
  const sky = new SkyComposite(map, {} as ApiClient, {
    theme: DEFAULT_THEME,
    cloudsVisible: options.clouds ?? true, rainVisible: options.rain ?? false, isobarsVisible: options.isobars ?? true,
    fields: { load: options.load ?? (async () => 'unavailable'), warm: options.warm ?? (async () => {}), dispose() {} } as never,
    onStatus: status => statuses.push(status)
  });
  onTestFinished(() => sky.destroy());
  return { sky, statuses };
}

beforeEach(() => {
  remapSupported = true;
  sampler.cache.clear(); sampler.loads.clear(); sampler.loadNeeds.length = 0; rain.cached.clear(); rain.refreshes.length = 0;
  rain.paused = false; rain.cleared = 0;
  clouds.painted.length = 0; clouds.ids.length = 0; isobars.painted.length = 0;
});

describe('SkyComposite selection identity', () => {
  const b1 = build('b1');

  const grid = { kind: 'regular-latlon', width: 3, height: 3, lat0: 35, lon0: 40, dx: 5, dy: 5, wrapLongitude: false, earthRadiusM: 6371000 };
  const numeric = { ...b1, manifest: { ...b1.manifest, surfaces: [{ kind: 'native', grid }] } } as unknown as PinnedBuild;

  it('drops a partially sampled pan on reversal and never promotes a superseded hour', async () => {
    const listen = vi.spyOn(map, 'on');
    const jobs: { signal: AbortSignal; done: Deferred<void> }[] = [];
    const paint = vi.spyOn(clouds, 'paint').mockImplementation((...args) => {
      const { signal } = (args as unknown[])[4] as { signal: AbortSignal };
      const done = deferred<void>();
      jobs.push({ signal, done });
      return done.promise;
    });
    onTestFinished(() => { listen.mockRestore(); paint.mockRestore(); });
    const release = vi.fn(), load = vi.fn().mockResolvedValue({ stride: 1, flags: new Uint8Array([252]), release });
    const { sky, statuses } = create({ clouds: true, isobars: false, load });
    sky.select(numeric, 'f1');
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'loading' });
    const start = listen.mock.calls.find(([type]) => type === 'movestart')![1];
    start({} as never);
    expect(jobs[0]!.signal.aborted).toBe(true);
    jobs[0]!.done.resolve();
    await flush();
    expect(release).toHaveBeenCalledTimes(1);
    sky.select(numeric, 'f1');
    await flush();
    sky.select(numeric, 'f2');
    await flush();
    sky.select(numeric, 'f2');
    await flush();
    expect(jobs).toHaveLength(3);
    expect(jobs[1]!.signal.aborted).toBe(true);
    jobs[1]!.done.resolve();
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'loading' });
    expect(release).toHaveBeenCalledTimes(2);
    jobs[2]!.done.resolve();
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'ready' });
    sky.clear();
    expect(release).toHaveBeenCalledTimes(3);
  });

  it('starts a cloud batch immediately only for a new hour on the same settled view', async () => {
    const listen = vi.spyOn(map, 'on'), moving = vi.spyOn(map, 'isMoving'), bounds = vi.spyOn(map, 'getBounds');
    const paint = vi.spyOn(clouds, 'paint');
    onTestFinished(() => { listen.mockRestore(); moving.mockRestore(); bounds.mockRestore(); paint.mockRestore(); vi.useRealTimers(); });
    const load = vi.fn().mockResolvedValue({ stride: 1, flags: new Uint8Array([252]), release() {} });
    const { sky } = create({ clouds: true, isobars: false, load });
    const handler = (type: string) => listen.mock.calls.find(([name]) => name === type)![1] as (event: never) => void;
    const select = async (frame: string, hourStep: boolean, run = numeric) => {
      paint.mockClear();
      sky.select(run, frame);
      await vi.advanceTimersByTimeAsync(0);
      expect(paint).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.anything(), expect.anything(), true, expect.objectContaining({ hourStep }));
    };
    vi.useFakeTimers();
    await select('f1', false);
    await select('f2', true);
    handler('movestart')({} as never);
    moving.mockReturnValue(true);
    await select('f3', false);
    moving.mockReturnValue(false);
    const previous = map.getBounds();
    bounds.mockReturnValue({ ...previous, getWest: () => 41 } as typeof previous);
    handler('moveend')({} as never);
    // Auto can reselect the shown hour before the move timer.
    await select('f3', false);
    await select('f4', false);
    await vi.advanceTimersByTimeAsync(40);
    expect(paint).toHaveBeenCalledOnce();
    bounds.mockReturnValue(previous);
    await select('f5', false);
    await select('f6', false, { ...numeric });
    sky.clear();
  });

  it('reads cover only when shown, independently of pressure, and releases it on hide', async () => {
    const release = vi.fn();
    const load = vi.fn().mockResolvedValue({ stride: 1, flags: new Uint8Array([252]), release });
    const { sky, statuses } = create({ clouds: false, load });
    sky.select(numeric, 'f1');
    expect(load).not.toHaveBeenCalled();
    sky.setVisibility({ cloudsVisible: true });
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'ready', isobars: 'loading' });
    sampler.loads.get('b1:f1')!.resolve(field('b1', 'f1', { cloudsEvaluated: false, hasClouds: false }));
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'ready', isobars: 'ready' });
    expect(sampler.loadNeeds.every(n => !n.needClouds)).toBe(true);
    sky.setVisibility({ cloudsVisible: false });
    expect(release).toHaveBeenCalledOnce();
  });

  it('uses the sampler and prepares later hours on a retained build with map data', async () => {
    const { sky, statuses } = create({ isobars: false });
    sky.select(numeric, 'f1');
    await flush();
    sampler.loads.get('b1:f1')!.resolve(field('b1', 'f1'));
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true });
    sky.prepare(numeric, 'f2');
    expect(sampler.loads.has('b1:f2')).toBe(true);
  });

  it('hides old paint and frees a masked replacement, ignoring a late hour', async () => {
    const release = vi.fn(), late = deferred<unknown>();
    const load = vi.fn().mockResolvedValueOnce({ stride: 1, flags: new Uint8Array([252]), release })
      .mockReturnValueOnce(late.promise).mockResolvedValueOnce({ stride: 1, flags: new Uint8Array([2]), release });
    const { sky, statuses } = create({ isobars: false, load });
    sky.select(numeric, 'f1');
    await flush();
    expect(clouds.visible).toBe(true);
    sky.select(numeric, 'f2');
    sky.select(numeric, 'f1');
    await flush();
    late.resolve({ stride: 1, flags: new Uint8Array([252]), release });
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'unavailable' });
    expect(clouds.visible).toBe(false);
    expect(release).toHaveBeenCalledTimes(3);
  });

  it('hides the previous hour while the next loads, and keeps it hidden when the load returns nothing', async () => {
    const { sky, statuses } = create();
    sampler.cache.set('b1:f0', field('b1', 'f0'));
    sky.select(b1, 'f0');
    expect(clouds.visible && isobars.visible).toBe(true);

    sky.select(b1, 'f1');
    expect(clouds.visible || isobars.visible).toBe(false);
    expect(statuses.at(-1)).toEqual({ clouds: 'loading', isobars: 'loading' });

    sampler.loads.get('b1:f1')!.resolve(null);
    await flush();
    expect(clouds.visible || isobars.visible).toBe(false);
    expect(statuses.at(-1)).toEqual({ clouds: 'unavailable', isobars: 'unavailable' });
  });

  it('leaves a channel empty when the replacement has no valid cells, and clears pressure lines and centres together', async () => {
    const { sky, statuses } = create();
    sampler.cache.set('b1:f0', field('b1', 'f0'));
    sky.select(b1, 'f0');
    sky.select(b1, 'f1');
    sampler.loads.get('b1:f1')!.resolve(field('b1', 'f1', { hasMslp: false }));
    await flush();
    expect(clouds.visible).toBe(true);
    expect(isobars.visible).toBe(false);
    expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true, isobars: 'unavailable' });
    // Data the model lacks is not a failure: a retry leaves it alone.
    const said = statuses.length;
    sky.retry();
    expect(statuses).toHaveLength(said);
  });

  it('asks again when a prefetch evicts the selected hour, and stays loading', async () => {
    const { sky, statuses } = create();
    sky.select(b1, 'f1');
    sampler.loads.get('b1:f1')!.resolve(undefined);
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'loading', isobars: 'loading' });
    sampler.loads.get('b1:f1')!.resolve(field('b1', 'f1'));
    await flush();
    expect(clouds.visible).toBe(true);
    expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true, isobars: 'ready' });
  });

  it('ignores a late result for an hour no longer selected', async () => {
    const { sky } = create();
    sky.select(b1, 'f0');
    sampler.cache.set('b1:f1', field('b1', 'f1'));
    sky.select(b1, 'f1');
    sampler.loads.get('b1:f0')!.resolve(field('b1', 'f0'));
    await flush();
    expect(clouds.painted).toEqual(['f1']);
    expect(clouds.visible).toBe(true);
  });

  it('swaps straight to a cached hour from another build without a fetch', () => {
    const { sky } = create();
    sampler.cache.set('b1:f0', field('b1', 'f0'));
    sampler.cache.set('b2:f0', field('b2', 'f0'));
    sky.select(b1, 'f0');
    sky.select(build('b2'), 'f0');
    expect(sampler.loads.size).toBe(0);
    expect(clouds.painted).toEqual(['f0', 'f0']);
    expect(clouds.visible).toBe(true);
  });

  it('hides old rain when the new hour fails, and reports it unavailable', async () => {
    const { sky, statuses } = create({ clouds: false, isobars: false, rain: true });
    rain.cached.add('b1:f0');
    sky.select(b1, 'f0');
    expect(rain.visible).toBe(true);
    sky.select(b1, 'f1');
    expect(rain.visible).toBe(false);
    rain.refreshes[0]!.resolve(false);
    await flush();
    expect(rain.visible).toBe(false);
    expect(statuses.at(-1)).toEqual({ rain: 'unavailable' });
  });

  it('loads a failed hour again on retry (the network is back), and does nothing while every channel is fine', async () => {
    const { sky, statuses } = create({ isobars: false, rain: true });
    sky.select(b1, 'f0');
    sampler.loads.get('b1:f0')!.resolve(null);
    rain.refreshes[0]!.resolve(false);
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'unavailable', rain: 'unavailable' });
    sampler.loads.clear();
    sky.retry();
    expect(rain.refreshes).toHaveLength(2);
    sampler.loads.get('b1:f0')!.resolve(field('b1', 'f0'));
    rain.refreshes[1]!.resolve(true);
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true, rain: 'ready' });
    sky.retry();
    expect(rain.refreshes).toHaveLength(2);
  });

  it('keeps the same hour drawn while a pan loads a wider field, reporting loading until covered (pending -> success)', async () => {
    const marks: Array<{ name: string; layer?: string | null }> = [];
    const markSpy = vi.spyOn(performance, 'mark').mockImplementation((name, options) => {
      marks.push({ name, layer: (options?.detail as { layer?: string | null } | undefined)?.layer });
      return undefined as never;
    });
    try {
      const { sky, statuses } = create({ rain: true });
      sky.select(b1, 'f0');
      sampler.loads.get('b1:f0')!.resolve(field('b1', 'f0'));
      rain.refreshes[0]!.resolve(true);
      await flush();
      expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true, isobars: 'ready', rain: 'ready' });
      expect(marks.filter(m => m.name === 'av:uploaded').map(m => m.layer)).toEqual(['clouds', 'isobars', 'rain']);

      marks.length = 0;
      sky.select(b1, 'f0');
      expect(clouds.visible && isobars.visible && rain.visible).toBe(true);
      expect(statuses.at(-1)).toEqual({ clouds: 'loading', isobars: 'loading', rain: 'loading' });
      expect(marks.filter(m => m.name === 'av:uploaded')).toEqual([]);

      sampler.loads.get('b1:f0')!.resolve(field('b1', 'f0'));
      rain.refreshes[1]!.resolve(true);
      await flush();
      expect(clouds.visible && isobars.visible && rain.visible).toBe(true);
      expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true, isobars: 'ready', rain: 'ready' });
      expect(marks.filter(m => m.name === 'av:uploaded').map(m => m.layer)).toEqual(['clouds', 'isobars', 'rain']);
    } finally {
      markSpy.mockRestore();
    }
  });

  it('transitions uncovered pan from loading to unavailable on failure without blanking overlap or emitting av:uploaded', async () => {
    const marks: Array<{ name: string; layer?: string | null }> = [];
    const markSpy = vi.spyOn(performance, 'mark').mockImplementation((name, options) => {
      marks.push({ name, layer: (options?.detail as { layer?: string | null } | undefined)?.layer });
      return undefined as never;
    });
    try {
      const { sky, statuses } = create({ rain: true });
      sky.select(b1, 'f0');
      sampler.loads.get('b1:f0')!.resolve(field('b1', 'f0'));
      rain.refreshes[0]!.resolve(true);
      await flush();
      expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true, isobars: 'ready', rain: 'ready' });

      marks.length = 0;
      sky.select(b1, 'f0');
      expect(clouds.visible && isobars.visible && rain.visible).toBe(true);
      expect(statuses.at(-1)).toEqual({ clouds: 'loading', isobars: 'loading', rain: 'loading' });
      expect(marks.filter(m => m.name === 'av:uploaded')).toEqual([]);

      sampler.loads.get('b1:f0')!.resolve(null);
      rain.refreshes[1]!.resolve(false);
      await flush();
      expect(clouds.visible && isobars.visible && rain.visible).toBe(true);
      expect(statuses.at(-1)).toEqual({ clouds: 'unavailable', isobars: 'unavailable', rain: 'unavailable' });
      expect(marks.filter(m => m.name === 'av:uploaded')).toEqual([]);
    } finally {
      markSpy.mockRestore();
    }
  });

  it('returns to ready and emits av:uploaded when panning back to a covered view while a pan load is pending', async () => {
    const marks: Array<{ name: string; layer?: string | null }> = [];
    const markSpy = vi.spyOn(performance, 'mark').mockImplementation((name, options) => {
      marks.push({ name, layer: (options?.detail as { layer?: string | null } | undefined)?.layer });
      return undefined as never;
    });
    try {
      const { sky, statuses } = create({ rain: true });
      sampler.cache.set('b1:f0', field('b1', 'f0'));
      rain.cached.add('b1:f0');
      sky.select(b1, 'f0');
      expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true, isobars: 'ready', rain: 'ready' });

      marks.length = 0;
      sampler.cache.clear();
      rain.cached.clear();
      sky.select(b1, 'f0');
      const heldSynoptic = sampler.loads.get('b1:f0')!;
      const heldRain = rain.refreshes[0]!;
      expect(clouds.visible && isobars.visible && rain.visible).toBe(true);
      expect(statuses.at(-1)).toEqual({ clouds: 'loading', isobars: 'loading', rain: 'loading' });
      expect(marks.filter(m => m.name === 'av:uploaded')).toEqual([]);

      sampler.cache.set('b1:f0', field('b1', 'f0'));
      rain.cached.add('b1:f0');
      sky.select(b1, 'f0');
      expect(clouds.visible && isobars.visible && rain.visible).toBe(true);
      expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true, isobars: 'ready', rain: 'ready' });
      expect(marks.filter(m => m.name === 'av:uploaded').map(m => m.layer)).toEqual(['clouds', 'isobars', 'rain']);

      heldSynoptic.resolve(null);
      heldRain.resolve(false);
      await flush();
      expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true, isobars: 'ready', rain: 'ready' });
    } finally {
      markSpy.mockRestore();
    }
  });

  it('reports loading (not unavailable) when a channel hidden or peeking mid-pan-load is re-enabled on an uncovered view', async () => {
    const { sky, statuses } = create();
    sky.select(b1, 'f0');
    sampler.loads.get('b1:f0')!.resolve(field('b1', 'f0'));
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true, isobars: 'ready' });

    // Hide clouds while an uncovered same-hour pan load is in flight, then let that load settle.
    sky.select(b1, 'f0');
    expect(statuses.at(-1)).toEqual({ clouds: 'loading', isobars: 'loading' });
    sky.setVisibility({ cloudsVisible: false });
    sampler.loads.get('b1:f0')!.resolve(field('b1', 'f0'));
    await flush();
    expect(statuses.at(-1)).toEqual({ isobars: 'ready' });

    // Re-enabling clouds on an uncovered view starts a fresh load and reports loading, not unavailable.
    sky.setVisibility({ cloudsVisible: true });
    expect(statuses.at(-1)).toEqual({ clouds: 'loading', isobars: 'loading' });
    sampler.loads.get('b1:f0')!.resolve(field('b1', 'f0'));
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true, isobars: 'ready' });

    // Same when peeking while an uncovered same-hour pan load settles.
    sky.select(b1, 'f0');
    expect(statuses.at(-1)).toEqual({ clouds: 'loading', isobars: 'loading' });
    sky.setVisibility({ peeking: true });
    sampler.loads.get('b1:f0')!.resolve(field('b1', 'f0'));
    await flush();
    sky.setVisibility({ peeking: false });
    expect(statuses.at(-1)).toEqual({ clouds: 'loading', isobars: 'loading' });
    sampler.loads.get('b1:f0')!.resolve(field('b1', 'f0'));
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true, isobars: 'ready' });
  });

  it('reports rain unavailable when a pan at the same hour fails, keeps the old picture, and ready again once a pan lands', async () => {
    const { sky, statuses } = create({ clouds: false, isobars: false, rain: true });
    rain.cached.add('b1:f0');
    sky.select(b1, 'f0');
    expect(statuses.at(-1)).toEqual({ rain: 'ready' });
    rain.cached.clear();
    sky.select(b1, 'f0');
    rain.refreshes[0]!.resolve(false);
    await flush();
    expect(statuses.at(-1)).toEqual({ rain: 'unavailable' });
    expect(rain.visible).toBe(true);
    // A peek and a pan that lands make it ready.
    sky.setVisibility({ peeking: true }); sky.setVisibility({ peeking: false });
    rain.refreshes.at(-1)!.resolve(true);
    await flush();
    expect(statuses.at(-1)).toEqual({ rain: 'ready' });
  });

  it('ignores a failed pan load once a later view painted from the cache', async () => {
    const { sky, statuses } = create({ clouds: false, isobars: false, rain: true });
    rain.cached.add('b1:f0');
    sky.select(b1, 'f0');
    rain.cached.clear();
    sky.select(b1, 'f0');
    rain.cached.add('b1:f0');
    sky.select(b1, 'f0');
    rain.refreshes[0]!.resolve(false);
    await flush();
    expect(statuses.at(-1)).toEqual({ rain: 'ready' });
  });

  it('reports clouds unavailable when a pan fails, but not pressure that already covers the view', async () => {
    const { sky, statuses } = create();
    sky.select(b1, 'f0');
    sampler.loads.get('b1:f0')!.resolve(field('b1', 'f0'));
    await flush();
    sky.select(b1, 'f0');
    sampler.loads.get('b1:f0')!.resolve(null);
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'unavailable', isobars: 'unavailable' });
    expect(clouds.visible).toBe(true);
    sampler.cache.set('b1:f0', field('b1', 'f0'));
    sky.select(b1, 'f0');
    expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true, isobars: 'ready' });
  });

  it('keeps pressure ready when clouds switched on fail to load over a view pressure already covers', async () => {
    const { sky, statuses } = create({ clouds: false, isobars: true });
    sampler.cache.set('b1:f0', field('b1', 'f0', { hasClouds: false, cloudsEvaluated: false }));
    sky.select(b1, 'f0');
    expect(statuses.at(-1)).toEqual({ isobars: 'ready' });
    sky.setVisibility({ cloudsVisible: true });
    sampler.loads.get('b1:f0')!.resolve(null);
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'unavailable', isobars: 'ready' });
    expect(isobars.painted.at(-1)).toBe('f0');
  });

  it('draws clouds from their own cached field when a combined pan load fails, also after a theme change', async () => {
    const { sky, statuses } = create();
    sky.select(b1, 'f0');
    sampler.loads.get('b1:f0')!.resolve(field('b1', 'f0', { id: 'old' } as never));
    await flush();
    sampler.current = field('b1', 'f0', { id: 'old' } as never) as never;
    sampler.cache.set('b1:f0', field('b1', 'f0', { id: 'clouds-only', hasMslp: false, mslpEvaluated: false } as never));
    sky.select(b1, 'f0');
    sampler.loads.get('b1:f0')!.resolve(null);
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true, isobars: 'unavailable' });
    const before = clouds.painted.length;
    sky.setTheme('slate' as never);
    expect(clouds.painted.length).toBeGreaterThan(before);
    expect(clouds.ids.at(-1)).toBe('clouds-only');
    sky.setVisibility({ peeking: true }); sky.setVisibility({ peeking: false });
    expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true, isobars: 'unavailable' });
    sampler.current = null;
  });

  it('keeps clouds drawn from their own cached field through a restyle when the last loaded view had none', async () => {
    const { sky, statuses } = create();
    sky.select(b1, 'f0');
    sampler.loads.get('b1:f0')!.resolve(field('b1', 'f0', { hasClouds: false } as never));
    await flush();
    sampler.current = field('b1', 'f0', { hasClouds: false } as never) as never;
    sampler.cache.set('b1:f0', field('b1', 'f0', { id: 'clouds-only', hasMslp: false, mslpEvaluated: false } as never));
    sky.select(b1, 'f0');
    sampler.loads.get('b1:f0')!.resolve(null);
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true, isobars: 'unavailable' });
    sky.setTheme('slate' as never);
    expect(clouds.visible).toBe(true);
    expect(clouds.ids.at(-1)).toBe('clouds-only');
    sky.setVisibility({ peeking: true }); sky.setVisibility({ peeking: false });
    expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true, isobars: 'unavailable' });
    sampler.current = null;
  });

  it('restyles clouds drawn from their own cached field after a failed hour change', async () => {
    const { sky } = create();
    sky.select(b1, 'f0');
    sampler.loads.get('b1:f0')!.resolve(field('b1', 'f0'));
    await flush();
    sampler.current = field('b1', 'f0') as never;
    sampler.cache.set('b1:f1', field('b1', 'f1', { id: 'f1-clouds', hasMslp: false, mslpEvaluated: false } as never));
    sky.select(b1, 'f1');
    sampler.loads.get('b1:f1')!.resolve(null);
    await flush();
    const before = clouds.ids.length;
    sky.setTheme('slate' as never);
    expect(clouds.ids.slice(before)).toEqual(['f1-clouds']);
    sampler.current = null;
  });

  it('keeps clouds and pressure unavailable after a failed pan through a theme change and a peek', async () => {
    const { sky, statuses } = create();
    sky.select(b1, 'f0');
    sampler.loads.get('b1:f0')!.resolve(field('b1', 'f0'));
    await flush();
    sampler.current = field('b1', 'f0') as never;
    sky.select(b1, 'f0');
    sampler.loads.get('b1:f0')!.resolve(null);
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'unavailable', isobars: 'unavailable' });
    sky.setTheme('slate' as never);
    sky.setVisibility({ peeking: true });
    sky.setVisibility({ peeking: false });
    expect(statuses.at(-1)).toEqual({ clouds: 'unavailable', isobars: 'unavailable' });
    sampler.current = null;
  });

  it('reuses a ready hour when a channel is hidden and shown again', () => {
    const { sky } = create();
    sampler.cache.set('b1:f0', field('b1', 'f0'));
    sky.select(b1, 'f0');
    sky.setVisibility({ cloudsVisible: false });
    expect(clouds.visible).toBe(false);
    sky.setVisibility({ cloudsVisible: true });
    expect(clouds.visible).toBe(true);
    expect(sampler.loads.size).toBe(0);
  });

  it('draws clouds and rain lighter over a drawn Field, without rain fill over Convergence, and as usual while peeking', () => {
    const { sky } = create();
    const view = { theme: 'stone', opacity: 0.7, opacityChoices: {}, units: 'metric', peeking: false, customLayer: null, reference: 'agl', liftVisible: true, cloudsVisible: true, rainVisible: true, isobarsVisible: false, convergenceLinesVisible: false, ascentOnly: false, airspaceVisible: false, windVisible: false, windStyle: 'trails', windPaused: false } as const;
    sky.update(view);
    expect([clouds.fade, rain.fill]).toEqual([0.5, 0.3]);
    sky.update({ ...view, customLayer: 'bl-convergence' });
    expect([clouds.fade, rain.fill]).toEqual([0.5, 0]);
    sky.update({ ...view, theme: 'slate' });
    expect(clouds.fade).toBeCloseTo(0.4);
    sky.update({ ...view, peeking: true });
    expect([clouds.fade, rain.fill]).toEqual([1, 1]);
    sky.update({ ...view, liftVisible: false });
    expect([clouds.fade, rain.fill]).toEqual([1, 1]);
  });

  it('reports a layer the build does not publish as unavailable from the cache too', () => {
    const { sky, statuses } = create();
    const cloudsOnly = { ...build('n1'), manifest: { buildId: 'n1', layers: ['cloud-cover-total'] } } as unknown as PinnedBuild;
    sampler.cache.set('n1:f1', field('n1', 'f1', { hasMslp: false, mslpEvaluated: false }));
    sky.select(cloudsOnly, 'f1');
    expect(statuses.at(-1)).toEqual({ clouds: 'ready', coarseClouds: true, isobars: 'unavailable' });
  });
});

describe('SkyComposite warming', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('resumes sky warming when the wheel returns before the next animation frame', () => {
    vi.useFakeTimers();
    const warm = vi.spyOn(sampler, 'warmHorizon');
    const { sky } = create(), current = build('b1');
    sampler.cache.set('b1:f0', field('b1', 'f0'));
    sky.select(current, 'f0');
    vi.advanceTimersByTime(1_000);
    expect(warm).toHaveBeenCalledOnce();
    sky.prepare(current, 'f8');
    sky.prepare(current, 'f0');
    // The Clock skips selection when the displayed hour never changed.
    vi.advanceTimersByTime(1_000);
    expect(warm).toHaveBeenCalledTimes(2);
    expect(warm).toHaveBeenLastCalledWith(current, 'f0', expect.anything(), expect.anything());
  });

  it('warms only the hour asked for, and stops the old hour\'s walk when the hour changes', async () => {
    vi.useFakeTimers();
    const warm = vi.spyOn(rain, 'warmHorizon'), pause = vi.spyOn(rain, 'pauseWarming');
    const warmSky = vi.spyOn(sampler, 'warmHorizon'), pauseSky = vi.spyOn(sampler, 'pauseWarming');
    const { sky } = create({ rain: true }), b1 = build('b1');
    rain.cached.add('b1:f0');
    sky.select(b1, 'f0');
    pause.mockClear(); pauseSky.mockClear();
    sky.prepare(b1, 'f3');
    expect(pauseSky).toHaveBeenCalledWith('f3');
    // A late paint of the shown hour leaves the prepared hour alone.
    sampler.loads.get('b1:f0')!.resolve(field('b1', 'f0'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(warmSky).not.toHaveBeenCalled();
    expect(warm).toHaveBeenCalledOnce();
    expect(warm).toHaveBeenLastCalledWith(b1, 'f3', expect.anything(), ['f3']);
    // Reverse before f3 displays, with no further prepare.
    sky.select(b1, 'f0');
    vi.advanceTimersByTime(1_000);
    expect(warmSky).toHaveBeenCalledOnce();
    expect(warm).toHaveBeenLastCalledWith(b1, 'f0', expect.anything());
    sky.prepare(b1, 'f3');
    expect(pause).not.toHaveBeenCalled();
    sky.select(b1, 'f3');
    expect(pause).toHaveBeenCalledOnce();
  });

  it('cancels warmTimer and pauses warming with zero new calls after hiding the last visible sky channel', () => {
    vi.useFakeTimers();
    const warmSampler = vi.spyOn(sampler, 'warmHorizon'), pauseSampler = vi.spyOn(sampler, 'pauseWarming');
    const warmRain = vi.spyOn(rain, 'warmHorizon'), pauseRain = vi.spyOn(rain, 'pauseWarming');
    const { sky } = create({ clouds: true, isobars: false, rain: true }), b1 = build('b1');
    sampler.cache.set('b1:f0', field('b1', 'f0'));
    rain.cached.add('b1:f0');
    sky.select(b1, 'f0');
    pauseSampler.mockClear(); pauseRain.mockClear();

    // Hide both channels before warmTimer fires: zero warming calls should start.
    sky.setVisibility({ cloudsVisible: false, rainVisible: false });
    expect(pauseSampler).toHaveBeenCalledOnce();
    expect(pauseRain).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1_000);
    expect(warmSampler).not.toHaveBeenCalled();
    expect(warmRain).not.toHaveBeenCalled();
  });

  it('pauses sampler and rain warming while peeking and resumes when peeking ends', () => {
    vi.useFakeTimers();
    const warmSampler = vi.spyOn(sampler, 'warmHorizon'), pauseSampler = vi.spyOn(sampler, 'pauseWarming');
    const warmRain = vi.spyOn(rain, 'warmHorizon'), pauseRain = vi.spyOn(rain, 'pauseWarming');
    const { sky } = create({ clouds: true, isobars: true, rain: true }), b1 = build('b1');
    sampler.cache.set('b1:f0', field('b1', 'f0'));
    rain.cached.add('b1:f0');
    sky.select(b1, 'f0');
    vi.advanceTimersByTime(1_000);
    expect(warmSampler).toHaveBeenCalledOnce();
    expect(warmRain).toHaveBeenCalledOnce();
    warmSampler.mockClear(); warmRain.mockClear();
    pauseSampler.mockClear(); pauseRain.mockClear();

    sky.setVisibility({ peeking: true });
    expect(pauseSampler).toHaveBeenCalledOnce();
    expect(pauseRain).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1_000);
    expect(warmSampler).not.toHaveBeenCalled();
    expect(warmRain).not.toHaveBeenCalled();

    sky.setVisibility({ peeking: false });
    vi.advanceTimersByTime(1_000);
    expect(warmSampler).toHaveBeenCalledOnce();
    expect(warmRain).toHaveBeenCalledOnce();
  });

  it('replans synoptic warming for mslp-hpa alone when hiding clouds while isobars stays visible', () => {
    vi.useFakeTimers();
    const warmSampler = vi.spyOn(sampler, 'warmHorizon'), pauseSampler = vi.spyOn(sampler, 'pauseWarming');
    const warmRain = vi.spyOn(rain, 'warmHorizon'), pauseRain = vi.spyOn(rain, 'pauseWarming');
    const { sky, statuses } = create({ clouds: true, isobars: true, rain: true }), b1 = build('b1');
    sampler.cache.set('b1:f0', field('b1', 'f0'));
    rain.cached.add('b1:f0');
    sky.select(b1, 'f0');
    vi.advanceTimersByTime(1_000);
    expect(warmSampler).toHaveBeenCalledWith(b1, 'f0', expect.anything(), { needClouds: true, needMslp: true });
    expect(warmRain).toHaveBeenCalledOnce();
    warmSampler.mockClear(); warmRain.mockClear();
    pauseSampler.mockClear(); pauseRain.mockClear();

    sky.setVisibility({ cloudsVisible: false });
    expect(pauseSampler).toHaveBeenCalledOnce();
    expect(pauseRain).not.toHaveBeenCalled();
    expect(clouds.visible).toBe(false);
    expect(isobars.visible).toBe(true);
    expect(statuses.at(-1)).toEqual({ isobars: 'ready', rain: 'ready' });

    vi.advanceTimersByTime(1_000);
    expect(warmSampler).toHaveBeenCalledOnce();
    expect(warmSampler).toHaveBeenCalledWith(b1, 'f0', expect.anything(), { needClouds: false, needMslp: true });
    expect(warmRain).not.toHaveBeenCalled();

    // Hiding the remaining channels cancels any further warming.
    warmSampler.mockClear(); pauseSampler.mockClear();
    sky.setVisibility({ isobarsVisible: false, rainVisible: false });
    expect(pauseSampler).toHaveBeenCalledOnce();
    expect(pauseRain).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1_000);
    expect(warmSampler).not.toHaveBeenCalled();
    expect(warmRain).not.toHaveBeenCalled();
  });

  it('keeps pending synoptic warming alive when rain is hidden before warmTimer fires', () => {
    vi.useFakeTimers();
    const warmSampler = vi.spyOn(sampler, 'warmHorizon');
    const warmRain = vi.spyOn(rain, 'warmHorizon'), pauseRain = vi.spyOn(rain, 'pauseWarming');
    const { sky } = create({ clouds: false, isobars: true, rain: true }), b1 = build('b1');
    sampler.cache.set('b1:f0', field('b1', 'f0'));
    rain.cached.add('b1:f0');
    sky.select(b1, 'f0');
    pauseRain.mockClear();

    sky.setVisibility({ rainVisible: false });
    expect(pauseRain).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1_000);
    expect(warmRain).not.toHaveBeenCalled();
    expect(warmSampler).toHaveBeenCalledOnce();
    expect(warmSampler).toHaveBeenCalledWith(b1, 'f0', expect.anything(), { needClouds: false, needMslp: true });
  });

  const numericGrid = { kind: 'regular-latlon', width: 3, height: 3, lat0: 35, lon0: 40, dx: 5, dy: 5, wrapLongitude: false, earthRadiusM: 6371000 };
  const numericBuild = (id = 'b1') => ({
    manifest: {
      buildId: id,
      layers: ['cloud-cover-total', 'cloud-cover-low', 'mslp-hpa', 'precip-rate'],
      mapData: { sha256: 'a', bytes: 1 },
      surfaces: [{ kind: 'native', grid: numericGrid }],
      frames: Array.from({ length: 10 }, (_, i) => ({ id: `f${i}`, validTime: new Date(Date.UTC(2026, 0, 1, i)).toISOString() }))
    },
    templates: {},
    expiresAtMs: Date.now() + 3_600_000
  }) as unknown as PinnedBuild;

  it('warms the next hours of numeric clouds only after the selected hour has drawn, respecting off-Wi-Fi reach and constrained networks', async () => {
    vi.useFakeTimers();
    const constrainedSpy = vi.spyOn(connection, 'constrainedNetwork').mockReturnValue(false);
    const offWifiSpy = vi.spyOn(connection, 'offWifi').mockReturnValue(true);
    onTestFinished(() => { constrainedSpy.mockRestore(); offWifiSpy.mockRestore(); });

    const first = deferred<unknown>(), release = vi.fn();
    const load = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({ stride: 1, flags: new Uint8Array([252]), release });
    const warmed: Array<{ frame: string; layer: string; priority: string }> = [];
    const warm = vi.fn(async (req: unknown) => {
      const r = req as { frame: string; layer: string; priority: string };
      warmed.push({ frame: r.frame, layer: r.layer, priority: r.priority });
    });
    const { sky } = create({ clouds: true, isobars: false, rain: false, load, warm });
    const nb = numericBuild('n1');
    sky.preferFrames(['f0', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7']);
    sky.select(nb, 'f0');

    // Never loads ahead of the selected hour.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(warmed).toEqual([]);

    // Once the selected hour draws, warms 3 next hours off Wi-Fi (both cloud-cover-total and cloud-cover-low).
    first.resolve({ stride: 1, flags: new Uint8Array([252]), release });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(warmed).toEqual([
      { frame: 'f1', layer: 'cloud-cover-total', priority: 'background' },
      { frame: 'f1', layer: 'cloud-cover-low', priority: 'background' },
      { frame: 'f2', layer: 'cloud-cover-total', priority: 'background' },
      { frame: 'f2', layer: 'cloud-cover-low', priority: 'background' },
      { frame: 'f3', layer: 'cloud-cover-total', priority: 'background' },
      { frame: 'f3', layer: 'cloud-cover-low', priority: 'background' }
    ]);

    // On Wi-Fi, reaches further (6 hours).
    warmed.length = 0;
    offWifiSpy.mockReturnValue(false);
    sky.select(nb, 'f1');
    await vi.advanceTimersByTimeAsync(1_000);
    const wifiFrames = [...new Set(warmed.map(w => w.frame))];
    expect(wifiFrames).toEqual(['f0', 'f2', 'f3', 'f4', 'f5', 'f6']);

    // On a constrained network, warms nothing.
    warmed.length = 0;
    constrainedSpy.mockReturnValue(true);
    sky.select(nb, 'f2');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(warmed).toEqual([]);
  });

  it('warms numeric cloud layers for the hour passed to prepare() and aborts ongoing horizon warming', async () => {
    vi.useFakeTimers();
    const constrainedSpy = vi.spyOn(connection, 'constrainedNetwork').mockReturnValue(false);
    const offWifiSpy = vi.spyOn(connection, 'offWifi').mockReturnValue(true);
    onTestFinished(() => { constrainedSpy.mockRestore(); offWifiSpy.mockRestore(); });

    const release = vi.fn();
    const load = vi.fn().mockResolvedValue({ stride: 1, flags: new Uint8Array([252]), release });
    const signals: Array<{ frame: string; layer: string; signal: AbortSignal }> = [];
    const warm = vi.fn(async (req: unknown) => {
      const r = req as { frame: string; layer: string; signal: AbortSignal };
      signals.push({ frame: r.frame, layer: r.layer, signal: r.signal });
      if (r.frame === 'f1' || r.frame === 'f5') await new Promise(() => {});
    });
    const { sky } = create({ clouds: true, isobars: false, rain: false, load, warm });
    const nb = numericBuild('n2');
    sky.preferFrames(['f0', 'f1', 'f2', 'f3']);
    sky.select(nb, 'f0');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(signals.map(s => `${s.frame}:${s.layer}`)).toEqual(['f1:cloud-cover-total', 'f1:cloud-cover-low']);
    const horizonSignal = signals[0]!.signal;
    expect(horizonSignal.aborted).toBe(false);

    // prepare() for another hour aborts the horizon warm and requests that hour's cloud layers.
    signals.length = 0;
    sky.prepare(nb, 'f5');
    await vi.advanceTimersByTimeAsync(0);
    expect(horizonSignal.aborted).toBe(true);
    expect(signals.map(s => `${s.frame}:${s.layer}`)).toEqual(['f5:cloud-cover-total', 'f5:cloud-cover-low']);

    // Hiding clouds aborts in-flight warming.
    const prepSignal = signals[0]!.signal;
    sky.setVisibility({ cloudsVisible: false });
    expect(prepSignal.aborted).toBe(true);
  });

  it('aborts the sibling cloud warm on partial rejection and ignores stale preferredFrames', async () => {
    vi.useFakeTimers();
    const constrainedSpy = vi.spyOn(connection, 'constrainedNetwork').mockReturnValue(false);
    const offWifiSpy = vi.spyOn(connection, 'offWifi').mockReturnValue(true);
    onTestFinished(() => { constrainedSpy.mockRestore(); offWifiSpy.mockRestore(); });

    const release = vi.fn();
    const load = vi.fn().mockResolvedValue({ stride: 1, flags: new Uint8Array([252]), release });
    const calls: Array<{ frame: string; layer: string; signal: AbortSignal }> = [];
    const warm = vi.fn(async (req: unknown) => {
      const r = req as { frame: string; layer: string; signal: AbortSignal };
      calls.push({ frame: r.frame, layer: r.layer, signal: r.signal });
      if (r.layer === 'cloud-cover-total') throw new Error('budget full');
      await new Promise(() => {});
    });
    const { sky } = create({ clouds: true, isobars: false, rain: false, load, warm });
    const nb = numericBuild('n3');
    // Stale preferredFrames from another build/hour does not include f4: falls back to pilotHorizonFrameOrder (f5 first).
    sky.preferFrames(['other-0', 'other-1', 'other-2']);
    sky.select(nb, 'f4');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls.map(c => `${c.frame}:${c.layer}`)).toEqual(['f5:cloud-cover-total', 'f5:cloud-cover-low']);
    expect(calls[1]!.signal.aborted).toBe(true);
  });
});

describe('SkyComposite without 2D canvas support', () => {
  const b1 = build('b1');

  it('reports clouds and rain unavailable while keeping vector isobars functional', async () => {
    remapSupported = false;
    const { sky, statuses } = create({ clouds: true, rain: true, isobars: true });
    sky.select(b1, 'f0');

    expect(statuses.at(-1)).toEqual({ clouds: 'unavailable', isobars: 'loading', rain: 'unavailable' });
    expect(sampler.loadNeeds).toEqual([{ needClouds: false, needMslp: true }]);
    expect(rain.refreshes).toHaveLength(0);

    sampler.loads.get('b1:f0')!.resolve(field('b1', 'f0', { hasClouds: false, cloudsEvaluated: false }));
    await flush();
    expect(statuses.at(-1)).toEqual({ clouds: 'unavailable', isobars: 'ready', rain: 'unavailable' });
    expect(isobars.visible).toBe(true);
    expect(clouds.visible).toBe(false);
    expect(rain.visible).toBe(false);
    expect(isobars.painted).toEqual(['f0']);
    expect(clouds.painted).toEqual([]);

    // Restyling still redraws vector isobars.
    sampler.current = field('b1', 'f0', { hasClouds: false, cloudsEvaluated: false }) as never;
    sky.setTheme('slate' as never);
    expect(isobars.painted).toEqual(['f0', 'f0']);
    sampler.current = null;

    // Retrying does not re-fetch unsupported raster channels.
    const loadsBefore = sampler.loadNeeds.length;
    sky.retry();
    expect(sampler.loadNeeds).toHaveLength(loadsBefore);

    // Hiding and re-showing unsupported channels updates status without fetching.
    sky.setVisibility({ cloudsVisible: false, rainVisible: false });
    expect(statuses.at(-1)).toEqual({ isobars: 'ready' });
    sky.setVisibility({ cloudsVisible: true, rainVisible: true });
    expect(statuses.at(-1)).toEqual({ clouds: 'unavailable', isobars: 'ready', rain: 'unavailable' });
    expect(sampler.loadNeeds).toHaveLength(loadsBefore);
    expect(rain.refreshes).toHaveLength(0);

    sky.destroy();
    expect(statuses.at(-1)).toEqual({});
  });

  it('does not fetch synoptic or rain data when only unsupported channels are requested', () => {
    remapSupported = false;
    const { sky, statuses } = create({ clouds: true, rain: true, isobars: false });
    sky.select(b1, 'f0');
    sky.prepare(b1, 'f1', 'clouds');
    sky.prepare(b1, 'f1', 'rain');
    expect(statuses.at(-1)).toEqual({ clouds: 'unavailable', rain: 'unavailable' });
    expect(sampler.loadNeeds).toEqual([]);
    expect(rain.refreshes).toHaveLength(0);
  });

  it('delegates relievePressure to clouds first and rain for remaining bytes', () => {
    const { sky } = create({ clouds: true, rain: true, isobars: false });
    const cloudsRelieve = vi.spyOn(clouds, 'relievePressure').mockReturnValueOnce(400);
    const rainRelieve = vi.spyOn(rain, 'relievePressure').mockReturnValueOnce(600);
    expect(sky.relievePressure(1000)).toBe(true);
    expect(cloudsRelieve).toHaveBeenCalledWith(1000);
    expect(rainRelieve).toHaveBeenCalledWith(600);
    cloudsRelieve.mockReturnValueOnce(1000);
    expect(sky.relievePressure(500)).toBe(true);
    expect(rainRelieve).toHaveBeenCalledTimes(1);
    cloudsRelieve.mockRestore();
    rainRelieve.mockRestore();
  });

  it('pauses and resumes rain animation via occluded without clearing retained rain data or hiding rainVisible', () => {
    const { sky, statuses } = create({ clouds: false, rain: true, isobars: false });
    rain.cached.add('b1:f0');
    sky.select(b1, 'f0');
    expect(rain.visible).toBe(true);
    expect(rain.paused).toBe(false);
    expect(statuses.at(-1)).toEqual({ rain: 'ready' });
    const clearedBefore = rain.cleared;
    const baseView = {
      theme: DEFAULT_THEME, opacity: 0.7, opacityChoices: {}, units: 'metric', peeking: false, customLayer: null, reference: 'agl',
      liftVisible: false, cloudsVisible: false, rainVisible: true, isobarsVisible: false, convergenceLinesVisible: false,
      ascentOnly: false, airspaceVisible: false, windVisible: false, windStyle: 'trails', windPaused: false
    } as const;

    sky.update({ ...baseView, occluded: true });
    expect(rain.paused).toBe(true);
    expect(rain.visible).toBe(true);
    expect(rain.cleared).toBe(clearedBefore);
    expect(statuses.at(-1)).toEqual({ rain: 'ready' });

    sky.update({ ...baseView, occluded: false });
    expect(rain.paused).toBe(false);
    expect(rain.visible).toBe(true);
    expect(rain.cleared).toBe(clearedBefore);
  });
});
