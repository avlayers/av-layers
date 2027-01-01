import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderedFrames } from '@av/contracts/publication';
import { createPreparationBudget, ForecastCapacityError, type PinnedBuild, type PreparationBudget, type PreparationLease } from '@av/client';
import { WindCapacityError, type WindPreparedGrid } from '@av/client/wind';
import { fixtureBuild } from '~tests/forecast-fixture';
import type { WindHeight } from './wind-model';

interface Request { frame: string; bounds: [number, number, number, number]; core?: number[]; finerThan?: number; signal: AbortSignal; startedAt: number }
interface Source {
  frame: string; disposed: number; prepared: Set<string | number>; fetchImpl: typeof fetch; settled: boolean;
  admitted?: Request['bounds']; requests: Request[]; readonly request: Request | undefined; numeric: number;
  resolve: ((status: 'ready' | 'unavailable') => void) | null; reject: ((error: Error) => void) | null;
  promote: () => void; setPriority: (priority: 'foreground' | 'background') => void;
  fields: Set<string | number>; fieldBuilds: number; memoryCalls: number;
}
function initial() {
  return {
    sources: [] as Source[], deferred: false, unavailable: new Set<string>(), preparations: [] as Array<[string, string | number]>,
    events: [] as string[], capacityFrame: '', capacityAvailable: false, reserved: 0, fieldCapacity: false,
    prepareUnavailable: new Set<string | number>(), prepareCapacity: new Set<string | number>(), prepareFailFrame: '',
    // A numeric cache of `numericLimit` bytes (0: unbounded); with `evictable`, a disposed source's bytes stay until the cache evicts them.
    numericLimit: 0, numericUsed: 0, numericChunk: 12 * 1024 * 1024, numericError: 'numeric' as 'numeric' | 'range', evictable: false, unreferenced: 0,
    overview: false, deferredHeights: new Set<WindHeight>(),
    pending: [] as Array<{ source: Source; height: WindHeight; signal: AbortSignal; resolve(): void }>
  };
}
const wind = vi.hoisted(() => initial());

/** One fake source for every session test here: loads, numeric and budget capacity, overview upgrades, and grid and sampler leases. */
vi.mock('@av/client/wind', () => {
  class WindCapacityError extends Error {
    readonly code = 'capacity';
    constructor(message = 'Wind cache exceeds byte budget', readonly resource: 'numeric' | 'preparation' = 'preparation') { super(message); }
  }
  let serial = 0;
  return {
  WindCapacityError,
  WindDataSource: class {
    frame = '';
    disposed = 0;
    readonly prepared = new Set<string | number>();
    readonly fields = new Set<string | number>();
    private readonly leases = new Map<string, { height: WindHeight; lease: PreparationLease }>();
    fieldBuilds = 0;
    memoryCalls = 0;
    readonly requests: Request[] = [];
    admitted?: Request['bounds'];
    readonly isOverview = wind.overview;
    overviewStride = wind.overview ? 4 : null;
    readonly fetchImpl: typeof fetch;
    reservation = false;
    lease: { release(): void } | null = null;
    numeric = 0;
    budget?: PreparationBudget;
    resolve: Source['resolve'] = null;
    reject: Source['reject'] = null;
    promote = vi.fn();
    setPriority = vi.fn();
    settled = false;
    constructor(_base: string, options: { fetchImpl: typeof fetch; budget?: PreparationBudget }) { this.fetchImpl = options.fetchImpl; this.budget = options.budget; wind.sources.push(this as unknown as Source); }
    get request() { return this.requests.at(-1); }
    load(request: Omit<Request, 'startedAt'>): Promise<'ready' | 'unavailable'> {
      this.frame = request.frame; this.requests.push({ ...request, startedAt: Date.now() }); this.admitted = request.bounds;
      if (request.finerThan) this.overviewStride = request.finerThan / 2;
      if (wind.numericLimit) {
        if (wind.numericUsed + wind.numericChunk > wind.numericLimit) return Promise.reject(wind.numericError === 'numeric' ? new WindCapacityError(undefined, 'numeric') : new RangeError('Wind cache exceeds byte budget'));
        const lease = this.budget?.reserve('wind-numeric', wind.numericChunk);
        if (this.budget && !lease) return Promise.reject(new RangeError('Wind cache exceeds byte budget'));
        this.lease = lease ?? null; this.numeric = wind.numericChunk; wind.numericUsed += this.numeric;
      }
      if (request.frame === wind.capacityFrame && !wind.capacityAvailable) {
        this.reservation = true; wind.reserved++;
        return Promise.reject(new RangeError('Wind cache exceeds byte budget'));
      }
      // An overview's finer reload waits for the test.
      if (wind.deferred || request.finerThan) return new Promise((resolve, reject) => { this.resolve = value => { this.settled = true; resolve(value); }; this.reject = error => { this.settled = true; reject(error); }; });
      this.settled = true;
      return Promise.resolve(wind.unavailable.has(request.frame) ? 'unavailable' : 'ready');
    }
    dispose(): void {
      wind.events.push(`dispose:${this.frame}`);
      if (this.disposed++) return;
      if (this.reservation) { this.reservation = false; wind.reserved--; }
      if (wind.evictable) wind.unreferenced += this.numeric; else wind.numericUsed -= this.numeric;
      this.numeric = 0; this.lease?.release(); this.lease = null;
      for (const { lease } of this.leases.values()) lease.release();
      this.leases.clear();
    }
    /** Grids and samplers hold the shared budget like the real ones, by height. */
    private leased(owner: 'wind-prepared' | 'wind-sampler', height: WindHeight, bytes: number) {
      const key = `${owner}:${height}`;
      if (!this.budget || this.leases.has(key)) return;
      const lease = this.budget.reserve(owner, bytes);
      if (!lease) throw new WindCapacityError();
      this.leases.set(key, { height, lease });
    }
    prepare(height: WindHeight): WindPreparedGrid | undefined {
      this.leased('wind-prepared', height, 80);
      this.prepared.add(height); wind.preparations.push([this.frame, height]); wind.events.push(`prepare:${height}`);
      if (this.frame === wind.prepareFailFrame) throw new Error('prepare failed');
      if (wind.prepareCapacity.has(height)) throw new RangeError('Wind cache exceeds byte budget');
      if (wind.prepareUnavailable.has(height)) return undefined;
      return { bounds: this.admitted ?? [0, 0, 1, 1], data: new Uint8Array(4), size: 1, height, key: `${this.frame}:${height}`, serial: ++serial };
    }
    hasPrepared(height: WindHeight): boolean { return this.prepared.has(height); }
    async prepareAsync(height: WindHeight, options?: { signal: AbortSignal }) {
      if (!wind.deferredHeights.has(height)) return this.prepare(height);
      // A deliberately late producer: the session must check ownership even after cancellation.
      return new Promise<WindPreparedGrid>(resolve => wind.pending.push({ source: this as unknown as Source, height, signal: options!.signal, resolve: () => {
        resolve({ bounds: this.admitted!, data: new Uint8Array(4), size: 1, height, key: `${this.frame}:${height}`, serial: ++serial });
        if (!this.disposed) this.prepare(height);
      } }));
    }
    hasField(height: WindHeight): boolean { return this.fields.has(height); }
    field(height: WindHeight) {
      if (wind.fieldCapacity) throw new RangeError('Wind cache exceeds byte budget');
      if (!this.fields.has(height)) { this.leased('wind-sampler', height, 120); this.fields.add(height); this.fieldBuilds++; }
      return { sample: () => ({ u: height === 500 ? 5 : 1, v: 2, status: 0 }) };
    }
    trimHeights(height: WindHeight, retain?: WindHeight) {
      for (const [key, { height: held, lease }] of this.leases) if (held !== height && held !== retain) { lease.release(); this.leases.delete(key); }
    }
    sample(_lat: number, _lon: number, _height: WindHeight) { return { u: 1, v: 2, status: 'valid' }; }
    memoryUsage() { this.memoryCalls++; return { preparedBytes: 0, fieldSamplerBytes: 0, numericBytes: 0, horizonNumericRemaining: 4096 }; }
  }
}; });

import { createWindSession, type WindSession } from './wind-session';

type ProposedSession = WindSession & {
  readonly ready: ReadonlyMap<string, ReadonlySet<WindHeight>>;
  readonly staged: { build: PinnedBuild; frame: string; height: WindHeight } | null;
  showHour(target: { build: PinnedBuild; frame: string }): void;
};

const NEAR = { west: 44.4, east: 44.5, south: 40.1, north: 40.2 };
const ARMENIA = { west: 44.27798057856188, east: 44.72201942143812, south: 40.104612670852696, north: 40.29538732914732 };
const opened: WindSession[] = [];
// Wi-Fi: the full horizon warms; the bounded window has its own test.
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('navigator', { connection: { type: 'wifi' } }); });
afterEach(() => {
  for (const session of opened.splice(0)) session.destroy();
  vi.useRealTimers(); Object.assign(wind, initial());
});

const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const loads = (frame: string) => wind.sources.filter(source => source.frame === frame).length;
const requests = (sources = wind.sources) => sources.reduce((sum, source) => sum + source.requests.length, 0);
function live(build: PinnedBuild): PinnedBuild {
  (build as { expiresAtMs: number }).expiresAtMs = Date.now() + 86_400_000;
  (build.manifest as unknown as { mapData: { sha256: string; bytes: number } }).mapData = { sha256: 'a', bytes: 1 };
  return build;
}

function harness({ lowMemory = false, budget, bounds = { west: -110, east: -90, south: 30, north: 45 }, raster = false, zoom = 5 }:
  { lowMemory?: boolean; budget?: PreparationBudget; bounds?: typeof NEAR; raster?: boolean; zoom?: number } = {}) {
  const build = live(fixtureBuild());
  const frames = renderedFrames(build.manifest).map(frame => frame.id);
  const state: { build: PinnedBuild; selectedFrame: string; height: WindHeight; visible: boolean; mapReady: boolean; expired: boolean; mapFailed: boolean; aborted: boolean } = {
    build, selectedFrame: frames[0]!, height: 'surface', visible: true, mapReady: true, expired: false, mapFailed: false, aborted: false
  };
  let shown: { build: PinnedBuild; frame: string } | null = raster ? { build, frame: frames[0]! } : null;
  const scheduler = { fetch: vi.fn(async () => new Response()) as typeof fetch };
  const cache = {
    isBuildUnavailable: () => false, get allocatedBytes() { return wind.numericLimit ? wind.numericUsed : wind.capacityFrame && !wind.capacityAvailable ? 1024 : 0; }, clear: vi.fn(), onRelease: null as null | (() => void),
    evictUnreferenced: () => { const freed = wind.unreferenced; wind.numericUsed -= freed; wind.unreferenced = 0; return freed; }
  };
  const field = { install: vi.fn(), setField: vi.fn(), setPrepared: vi.fn(), clear: vi.fn(() => { wind.events.push('clear'); }) };
  const publish = { status: vi.fn(), quality: vi.fn(), displayed: vi.fn(), reservation: vi.fn(), pointWind: vi.fn() };
  const selectedPending = vi.fn();
  const relieveDisplay = vi.fn<() => boolean>(() => false);
  const session = createWindSession({
    apiBaseUrl: 'https://api.test', lowMemory, scheduler, cache, budget, field, publish, selectedPending, relieveDisplay,
    map: { getCenter: () => ({ lat: 40.2, lng: 44.5 }), getZoom: () => zoom, getBounds: () => ({ getWest: () => bounds.west, getEast: () => bounds.east, getSouth: () => bounds.south, getNorth: () => bounds.north }) },
    state: () => state, shownHour: () => shown, replacementFailed: () => false
  });
  opened.push(session);
  return { session: session as ProposedSession, state, build, frames, scheduler, cache, field, publish, selectedPending, relieveDisplay,
    setBounds: (value: typeof bounds) => { bounds = value; }, setRaster: (frame: string) => { shown = { build, frame }; } };
}
/** A harness whose first frame is shown, loaded and installed. */
async function installed() {
  const f = harness({ raster: true });
  f.session.update();
  await run(0);
  return f;
}

it.each([false, true])('warms every rendered frame across days for a wide viewport, and again for a small one, with lowMemory=%s', async lowMemory => {
  const f = harness({ lowMemory });
  expect(new Set(renderedFrames(f.build.manifest).map(frame => frame.validTime.slice(0, 10))).size).toBeGreaterThan(1);
  f.session.update();
  await run(20_000);
  expect(new Set(wind.sources.flatMap(source => source.requests.map(request => request.frame)))).toEqual(new Set(f.frames));
  expect(wind.sources[0]!.frame).toBe(f.frames[0]);
  const wide = wind.sources.length;
  wind.preparations.length = 0;
  f.setBounds(ARMENIA); f.session.update();
  await run(5_000);
  expect(new Set(wind.sources.slice(wide).map(source => source.frame))).toEqual(new Set(f.frames));
  expect(new Set(wind.preparations.map(([frame]) => frame))).toEqual(new Set(f.frames));
});

it('reads horizon protection without scanning every prepared frame', async () => {
  const f = harness(), frames = f.build.manifest.frames;
  const first = frames[0]!;
  while (frames.length < 40) frames.push({ ...first, id: `horizon-${frames.length}`, validTime: new Date(Date.parse(first.validTime) + frames.length * 3_600_000).toISOString() });
  f.build.manifest.mapFrameCount = frames.length;
  f.session.update();
  await run(20_000);
  expect(f.session.ready.size).toBe(32);
  for (const source of wind.sources) source.memoryCalls = 0;
  expect(f.session.horizonNumericRemaining).toBe(4096);
  expect(wind.sources.reduce((count, source) => count + source.memoryCalls, 0)).toBe(1);
  expect(wind.sources.find(source => source.frame === f.state.selectedFrame)!.memoryCalls).toBe(1);
});

it('runs six independent frame loads through the shared scheduler', async () => {
  wind.deferred = true;
  const f = harness({ bounds: NEAR });
  f.session.update();
  expect(wind.sources[0]!.frame).toBe(f.frames[0]);
  wind.sources[0]!.resolve!('ready');
  await run(2_000);
  const pending = wind.sources.filter(source => source.resolve && source.frame !== f.frames[0]);
  expect(pending).toHaveLength(6);
  expect(new Set(pending.map(source => source.frame)).size).toBe(6);
  for (const source of pending) await source.fetchImpl('https://api.test/wind');
  expect(f.scheduler.fetch).toHaveBeenCalledTimes(6);
});

it('promotes an in-progress selected frame without aborting or restarting its load', async () => {
  wind.deferred = true;
  const f = harness({ bounds: NEAR });
  f.session.update();
  wind.sources[0]!.resolve!('ready');
  await run(2_000);
  const promoted = wind.sources.find(source => source.frame === f.frames[1])!;
  expect(promoted).toBeDefined();
  const request = promoted.requests[0]!;
  f.state.selectedFrame = promoted.frame;
  f.session.update();
  expect(request.signal.aborted).toBe(false);
  expect(promoted.promote).toHaveBeenCalledOnce();
  expect(loads(promoted.frame)).toBe(1);
  expect(promoted.requests).toHaveLength(1);
  promoted.resolve!('ready');
  await run(0);
  expect(f.session.current?.frame).toBe(promoted.frame);
});

it('signals selected pending while acquisition is unresolved', async () => {
  wind.deferred = true;
  const f = harness();
  f.session.update();
  expect(f.selectedPending).toHaveBeenLastCalledWith(true);
  wind.sources[0]!.resolve!('ready');
  await run(0);
  expect(f.selectedPending).toHaveBeenLastCalledWith(false);
});

it('lets existing speculative loads finish without admitting distant work while selected wind is pending', async () => {
  wind.deferred = true;
  const f = harness(), frames = f.build.manifest.frames;
  frames.push({ ...frames[7]!, id: 'extra-8' }, { ...frames[7]!, id: 'extra-9' });
  f.build.manifest.mapFrameCount = frames.length;
  f.session.update();
  wind.sources[0]!.resolve!('ready');
  await run(1_000);
  expect(wind.sources.filter(source => source.frame !== f.frames[0])).toHaveLength(6);
  f.state.selectedFrame = 'extra-9';
  f.session.update();
  const selected = wind.sources.find(source => source.frame === 'extra-9')!;
  expect(selected).toBeDefined();
  wind.sources.find(source => source.frame === f.frames[1])!.resolve!('ready');
  await run(1_000);
  expect(loads('extra-8')).toBe(0);
  selected.resolve!('ready');
  await run(1_000);
  expect(loads('extra-8')).toBeGreaterThan(0);
});

it('bounds outstanding loads under rapid cold selections and demotes obsolete foreground sources', async () => {
  wind.deferred = true;
  const f = harness(), frames = f.build.manifest.frames;
  for (let i = 8; i < 40; i++) frames.push({ ...frames[7]!, id: `extra-${i}` });
  f.build.manifest.mapFrameCount = frames.length;
  f.session.update(); wind.sources[0]!.resolve!('ready');
  await run(1_000);
  expect(wind.sources.filter(source => !source.settled)).toHaveLength(6);
  f.state.selectedFrame = 'extra-8'; f.session.update();
  const first = wind.sources.find(source => source.frame === 'extra-8')!;
  expect(first).toBeDefined();
  for (let i = 9; i < 40; i++) { f.state.selectedFrame = `extra-${i}`; f.session.update(); }
  expect(first.setPriority).toHaveBeenCalledWith('background');
  expect(wind.sources.filter(source => !source.settled).length).toBeLessThanOrEqual(8);
});

it('stops loading the hours a new frame intent no longer wants, and keeps the ones it does', async () => {
  wind.deferred = true;
  const f = harness(), frames = f.build.manifest.frames;
  for (let i = 8; i < 40; i++) frames.push({ ...frames[7]!, id: `extra-${i}` });
  f.build.manifest.mapFrameCount = frames.length;
  f.session.update(); wind.sources[0]!.resolve!('ready');
  await run(1_000);
  const old = wind.sources.filter(source => !source.settled && source.frame !== f.frames[0]);
  expect(old).toHaveLength(6);
  f.state.selectedFrame = 'extra-30'; f.session.update();
  const kept = old.find(source => source.frame === f.frames[1])!;
  const near = ['extra-30', f.frames[1]!];
  f.session.preferFrames([...near, ...frames.map(frame => frame.id).reverse().filter(id => !near.includes(id))]);
  expect(old.filter(source => source !== kept).every(source => source.disposed > 0)).toBe(true);
  expect(kept.disposed).toBe(0);
  expect(wind.sources.find(source => source.frame === 'extra-30')!.disposed).toBe(0);
});

it('off Wi-Fi warms only the frame intent, and the hour shown until one arrives', async () => {
  vi.stubGlobal('navigator', { connection: { type: 'cellular', effectiveType: '4g' } });
  const f = harness();
  f.session.update();
  await run(1_000);
  expect(new Set(wind.sources.map(source => source.frame))).toEqual(new Set([f.frames[0]]));
  f.session.preferFrames([f.frames[0]!, f.frames[1]!, f.frames[2]!]);
  for (const source of wind.sources) if (!source.settled) source.resolve?.('ready');
  await run(5_000);
  expect(new Set(wind.sources.map(source => source.frame))).toEqual(new Set(f.frames.slice(0, 3)));
});

it('paces one background hour off Wi-Fi and promotes it on selection without restarting it', async () => {
  vi.stubGlobal('navigator', {});
  wind.deferred = true;
  const f = harness();
  f.session.preferFrames(f.frames);
  f.session.update();
  wind.sources[0]!.resolve!('ready');
  await run(100);
  expect(wind.sources.map(source => source.frame)).toEqual(f.frames.slice(0, 2));
  const next = wind.sources[1]!;
  f.state.selectedFrame = next.frame;
  f.session.update();
  expect(next.promote).toHaveBeenCalled();
  expect(next.request!.signal.aborted).toBe(false);
  expect(loads(next.frame)).toBe(1);
  next.resolve!('ready');
  await run(100);
  expect(f.session.current?.frame).toBe(next.frame);
});

it.each([true, false])('frees the background slot on a round trip when the selected hour loads before rest=%s', async beforeRest => {
  vi.stubGlobal('navigator', { connection: { type: 'cellular' } });
  wind.deferred = true;
  const f = harness(), hours = f.frames.slice(3);
  f.state.selectedFrame = hours[0]!;
  f.session.preferFrames(hours, 3);
  f.session.update();
  f.state.selectedFrame = f.frames[0]!;
  f.session.update();
  const abandoned = wind.sources[1]!;
  f.state.selectedFrame = hours[0]!;
  f.session.update();
  if (beforeRest) { wind.sources[0]!.resolve!('ready'); await run(100); }
  f.session.preferFrames(hours, 3);
  if (!beforeRest) wind.sources[0]!.resolve!('ready');
  await run(100);
  expect(abandoned.request!.signal.aborted).toBe(true);
  expect(loads(hours[0]!)).toBe(1);
  expect(loads(hours[1]!)).toBe(1);
});

it('counts a loading retry against the single background slot on return', async () => {
  vi.stubGlobal('navigator', {});
  wind.deferred = true;
  const f = harness(), current = f.frames[0]!, next = f.frames[1]!, previous = f.frames[2]!;
  f.session.preferFrames([current, next, previous]);
  f.session.update();
  wind.sources[0]!.resolve!('ready');
  await run(100);
  wind.sources[1]!.resolve!('unavailable');
  await run(30_001);
  const stalled = wind.sources[2]!;
  expect(stalled.frame).toBe(previous);
  f.state.selectedFrame = next;
  f.session.update();
  const retry = wind.sources[3]!;
  expect(retry.frame).toBe(next);
  f.state.selectedFrame = current;
  f.session.update();
  f.session.preferFrames([current, next, previous]);
  expect(retry.request!.signal.aborted).toBe(false);
  expect(stalled.request!.signal.aborted).toBe(true);
});

it('skips a narrow plan and prunes the next wind load only when the Clock settles off Wi-Fi', async () => {
  vi.stubGlobal('navigator', { connection: { type: 'cellular' } });
  wind.deferred = true;
  const f = harness();
  f.session.preferFrames(f.frames);
  f.session.update();
  wind.sources[0]!.resolve!('ready');
  await run(100);
  const narrow = wind.sources[1]!;
  narrow.admitted = [0, 0, 1, 1];
  narrow.resolve!('ready');
  await run(100);
  expect(wind.sources.map(source => source.frame)).toEqual(f.frames.slice(0, 3));
  f.state.selectedFrame = f.frames.at(-1)!;
  f.session.update();
  const loading = wind.sources[2]!.request!.signal;
  expect(loading.aborted).toBe(false);
  expect(wind.sources.at(-1)!.frame).toBe(f.state.selectedFrame);
  f.session.preferFrames([f.state.selectedFrame, f.frames.at(-2)!]);
  expect(loading.aborted).toBe(true);
  expect(wind.sources.at(-1)!.request!.signal.aborted).toBe(false);
});

async function meteredReversal() {
  const connection = Object.assign(new EventTarget(), { type: 'cellular' });
  vi.stubGlobal('navigator', { connection });
  wind.deferred = true;
  const f = harness(), a = f.frames[0]!, b = f.frames[1]!, c = f.frames[2]!, d = f.frames[3]!;
  const select = (hour: string, warm: string) => {
    f.state.selectedFrame = hour;
    f.session.update();
    f.session.preferFrames([hour, warm]);
    return run(10);
  };
  f.session.preferFrames([a, b]);
  f.session.update();
  wind.sources[0]!.resolve!('ready');
  await run(10);
  wind.sources[1]!.resolve!('ready');
  await run(10);
  await select(b, c);
  const first = wind.sources.at(-1)!;
  expect(first.frame).toBe(c);
  await run(1_550);
  await select(a, d);
  expect(first.request!.signal.aborted).toBe(true);
  first.resolve!('ready');
  const second = wind.sources.at(-1)!;
  expect(second.frame).toBe(d);
  await run(1_600);
  await select(b, c);
  expect(second.request!.signal.aborted).toBe(true);
  second.resolve!('ready');
  await run(10);
  expect(loads(c)).toBe(1);
  return { ...f, connection, select, a, b, c, d };
}

it('rests interrupted metered previews across reversals, then resumes the preferred hour', async () => {
  const { a, b, c, d, select } = await meteredReversal();
  for (let i = 0; i < 2; i++) {
    await run(1_600); await select(a, d);
    await run(1_550); await select(b, c);
    expect([loads(c), loads(d)]).toEqual([1, 1]);
  }
  await run(2_000);
  expect([loads(c), loads(d)]).toEqual([2, 1]);
});

it('selects a paused hour immediately, even while reversing', async () => {
  const { a, c, d, select } = await meteredReversal();
  await select(a, d);
  expect(loads(c)).toBe(1);
  await select(c, d);
  expect(loads(c)).toBe(2);
  expect(wind.sources.at(-1)!.request!.signal.aborted).toBe(false);
});

it('warms ahead when forward travel continues', async () => {
  const { c, d, select } = await meteredReversal();
  await select(c, d);
  expect(loads(c)).toBe(2);
  wind.sources.at(-1)!.resolve!('ready');
  await run(10);
  expect(loads(d)).toBe(2);
});

it('resumes an interrupted preview on Wi-Fi', async () => {
  const { c, connection } = await meteredReversal();
  connection.type = 'wifi';
  connection.dispatchEvent(new Event('change'));
  await run(10);
  expect(loads(c)).toBe(2);
});

it('keeps a paused preview local to the current view', async () => {
  const { session, setBounds, c } = await meteredReversal();
  setBounds(ARMENIA);
  session.update();
  wind.sources.at(-1)!.resolve!('ready');
  await run(10);
  expect(loads(c)).toBe(2);
});

it('passes the actual camera as core before the optional pan halo', () => {
  const f = harness({ bounds: { west: 44, east: 45, south: 40, north: 41 } });
  f.session.update();
  const { core, bounds } = wind.sources[0]!.requests[0]!;
  expect(core).toEqual([44, 40, 45, 41]);
  expect(bounds[0]).toBeLessThan(44);
  expect(bounds[1]).toBeLessThan(40);
  expect(bounds[2]).toBeGreaterThan(45);
  expect(bounds[3]).toBeGreaterThan(41);
});

it('keeps installed wind and prepared days during a short pan inside the retained halo', async () => {
  const f = harness({ bounds: NEAR, raster: true });
  f.session.update();
  await run(1_000);
  const sources = [...wind.sources], installed = f.session.installed, ready = f.session.preparation.ready;
  expect(ready).toBe(f.frames.length);
  expect(installed).not.toBeNull();
  f.field.clear.mockClear(); f.field.install.mockClear();
  f.setBounds({ west: 44.41, east: 44.51, south: 40.11, north: 40.21 });
  f.session.reconcile();
  f.session.update();
  await run(1_000);
  expect(f.session.installed).toEqual(installed);
  expect(f.session.preparation.ready).toBe(ready);
  expect(wind.sources).toEqual(sources);
  expect(sources.some(source => source.disposed > 0)).toBe(false);
  expect(f.field.clear).not.toHaveBeenCalled();
  expect(f.field.install).not.toHaveBeenCalled();
});

it('keeps native profiles and prepares the selected height first, then the full axis', async () => {
  const f = harness({ bounds: NEAR });
  f.session.update();
  await run(20_000);
  const sources = [...wind.sources], count = requests(sources);
  wind.preparations.length = 0;
  f.state.height = 500;
  f.session.heightChanged('surface');
  await run(1_000);
  expect(wind.preparations[0]).toEqual([f.state.selectedFrame, 500]);
  expect(new Set(wind.preparations.filter(([, height]) => height === 500).map(([frame]) => frame))).toEqual(new Set(f.frames));
  expect(wind.sources).toEqual(sources);
  expect(requests(sources)).toBe(count);
  expect(sources.every(source => source.prepared.has('surface') && source.prepared.has(500))).toBe(true);
  expect(sources.every(source => source.fields.has('surface') && source.fields.has(500))).toBe(true);
});

it('keeps cached samplers ready across repeated warm height and time changes', async () => {
  const f = harness({ raster: true });
  f.session.update();
  await run(20_000);
  expect(wind.sources.every(source => source.fields.has('surface'))).toBe(true);
  f.state.height = 500; f.session.heightChanged('surface');
  await run(1_000);
  const builds = wind.sources.map(source => source.fieldBuilds);
  for (const frame of [f.frames[3]!, f.frames[6]!, f.frames[1]!]) {
    f.state.selectedFrame = frame; f.session.update();
    f.session.showHour({ build: f.build, frame });
    f.setRaster(frame); f.session.reconcile();
  }
  f.state.height = 'surface'; f.session.heightChanged(500);
  await run(1_000);
  expect(wind.sources.map(source => source.fieldBuilds)).toEqual(builds);
  expect([...f.session.ready.values()].every(heights => heights.has('surface') && heights.has(500))).toBe(true);
});

it('clears the installed old height and point sampler before an unavailable height preparation', async () => {
  const f = await installed();
  expect(f.session.installed?.height).toBe('surface');
  wind.prepareUnavailable.add(500);
  wind.events.length = 0; f.field.clear.mockClear(); f.publish.pointWind.mockClear();
  f.state.height = 500;
  f.session.heightChanged('surface');
  expect(f.field.clear).toHaveBeenCalledOnce();
  expect(wind.events.indexOf('clear')).toBeLessThan(wind.events.indexOf('prepare:500'));
  expect(f.session.installed).toBeNull();
  expect(f.publish.displayed).toHaveBeenLastCalledWith(false);
  expect(f.publish.pointWind).toHaveBeenCalledOnce();
  f.session.reconcile();
  expect(f.session.installed).toBeNull();
  await run(0);
  expect(f.session.installed).toBeNull();
  expect(f.publish.status).toHaveBeenLastCalledWith('unavailable');
});

it('clears the installed old height before a capacity-limited preparation and keeps it cleared', async () => {
  const f = await installed();
  expect(f.session.installed?.height).toBe('surface');
  const installs = f.field.install.mock.calls.length;
  wind.prepareCapacity.add(500);
  wind.events.length = 0; f.field.clear.mockClear(); f.publish.pointWind.mockClear();
  f.state.height = 500;
  f.session.heightChanged('surface');
  expect(f.field.clear).toHaveBeenCalledOnce();
  expect(wind.events.indexOf('clear')).toBeLessThan(wind.events.indexOf('prepare:500'));
  expect(f.session.installed).toBeNull();
  expect(f.session.displayed).toBe(false);
  expect(f.publish.status).toHaveBeenLastCalledWith('loading');
  await run(5_000);
  f.session.reconcile();
  expect(f.session.installed).toBeNull();
  expect(f.session.displayed).toBe(false);
  expect(f.field.install).toHaveBeenCalledTimes(installs);
});

it('keeps this hour\'s wind on screen after a pan out of its field, drops its readiness, and restores the warm job on pan back', async () => {
  const f = harness({ bounds: NEAR, raster: true });
  f.session.update();
  await run(20_000);
  const sources = [...wind.sources], count = requests(sources);
  expect(f.session.installed?.frame).toBe(f.frames[0]);
  expect(f.session.ready.get(f.frames[0]!)).toEqual(new Set(['surface']));
  expect(f.session.preparation.ready).toBeGreaterThan(0);
  f.setBounds({ west: 10, east: 20, south: 0, north: 10 });
  f.field.clear.mockClear();
  f.session.reconcile();
  expect(f.session.installed?.frame).toBe(f.frames[0]);
  expect(f.field.clear).not.toHaveBeenCalled();
  expect(f.session.ready.has(f.frames[0]!)).toBe(false);
  expect(f.session.current).toBeNull();
  expect(f.session.staged).toBeNull();
  expect(f.session.preparation.ready).toBe(0);
  const installs = f.field.install.mock.calls.length;
  f.session.showHour({ build: f.build, frame: f.frames[0]! });
  expect(f.session.installed?.frame).toBe(f.frames[0]);
  expect(f.field.install).toHaveBeenCalledTimes(installs);
  // Another hour never shows under this one's field.
  f.session.showHour({ build: f.build, frame: f.frames[1]! });
  expect(f.session.installed).toBeNull();
  f.setBounds(NEAR);
  f.session.reconcile();
  expect(f.session.installed).toMatchObject({ frame: f.frames[0], height: 'surface' });
  expect(f.session.ready.get(f.frames[0]!)).toEqual(new Set(['surface']));
  expect(f.session.current?.frame).toBe(f.frames[0]);
  expect(f.session.preparation.ready).toBeGreaterThan(0);
  expect(wind.sources).toEqual(sources);
  expect(requests(sources)).toBe(count);
  expect(sources.some(source => source.disposed > 0)).toBe(false);
  f.session.destroy();
  expect(sources.every(source => source.disposed > 0)).toBe(true);
});

it('drops expired build readiness, current, staged, and installed wind', async () => {
  const f = await installed();
  expect(f.session.installed?.frame).toBe(f.frames[0]);
  (f.build as { expiresAtMs: number }).expiresAtMs = Date.now() - 1;
  f.session.reconcile();
  const { ready, current, staged, preparation, installed: shown } = f.session;
  expect([ready.size, current, staged, preparation.ready, shown]).toEqual([0, null, null, 0, null]);
});

it('reports exact retained frame and height readiness instead of only a matching count', async () => {
  const f = harness({ bounds: NEAR });
  wind.unavailable.add(f.frames[1]!);
  f.session.update();
  await run(5_000);
  expect(f.session.ready).toBeInstanceOf(Map);
  expect(f.session.ready.get(f.frames[0]!)).toEqual(new Set(['surface']));
  expect(f.session.ready.has(f.frames[1]!)).toBe(false);
  expect(f.session.ready.get(f.frames[2]!)).toEqual(new Set(['surface']));
});

it('does not mark a prepared lattice ready when its raw sampler cannot be admitted', async () => {
  wind.fieldCapacity = true;
  const f = harness();
  f.session.update();
  await run(1_000);
  expect(wind.sources[0]!.prepared.has('surface')).toBe(true);
  expect(f.session.ready.get(f.frames[0]!)?.has('surface')).toBe(false);
  expect(f.session.preparation.limited).toBe(true);
  expect(f.selectedPending).toHaveBeenLastCalledWith(false);
});

it('wakes at the earliest cooldown without interaction', async () => {
  const f = harness({ bounds: NEAR });
  wind.unavailable.add(f.frames[1]!);
  wind.unavailable.add(f.frames[2]!);
  f.session.update();
  await run(10_000);
  expect(loads(f.frames[1]!)).toBe(1);
  expect(loads(f.frames[2]!)).toBe(1);
  const failed = wind.sources.filter(source => wind.unavailable.has(source.frame));
  const startedAt = (source: Source) => source.requests[0]!.startedAt;
  const earliest = failed.reduce((first, source) => startedAt(source) < startedAt(first) ? source : first);
  await run(startedAt(earliest) + 30_000 - Date.now() - 1);
  expect(loads(earliest.frame)).toBe(1);
  await run(1);
  expect(loads(earliest.frame)).toBeGreaterThan(1);
  for (const later of failed.filter(source => startedAt(source) > startedAt(earliest))) expect(loads(later.frame)).toBe(1);
});

it('bounds retries for a persistent terminal failure', async () => {
  const f = harness({ bounds: NEAR });
  wind.unavailable.add(f.frames[1]!);
  f.session.update();
  await run(40_000);
  expect(loads(f.frames[1]!)).toBeGreaterThan(1);
  await run(300_000);
  const attempts = loads(f.frames[1]!);
  expect(attempts).toBeLessThanOrEqual(8);
  await run(300_000);
  expect(loads(f.frames[1]!)).toBe(attempts);
});

it('automatically retries and terminates persistent preparation failure on the last frame', async () => {
  const f = harness(), frame = f.frames.at(-1)!;
  wind.prepareFailFrame = frame;
  f.session.update();
  await run(1_000);
  expect(f.session.failed.get(frame)?.attempts).toBe(1);
  await run(100_000);
  expect(f.session.failed.get(frame)).toEqual({ attempts: 4, retryAt: null });
  expect(loads(frame)).toBe(4);
  await run(300_000);
  expect(loads(frame)).toBe(4);
});

it('retains a previous core view across two move-end updates', async () => {
  const f = harness({ bounds: NEAR });
  f.session.update();
  await run(10_000);
  const old = wind.sources.find(source => source.frame === f.frames[0])!;
  const builds = old.fieldBuilds;
  f.setBounds({ west: 10, east: 11, south: 0, north: 1 }); f.session.update();
  await run(10_000);
  f.setBounds(NEAR); f.session.update();
  await run(1_000);
  expect(f.session.current?.source).toBe(old);
  expect([old.disposed, old.requests.length, old.fieldBuilds]).toEqual([0, 1, builds]);
});

it.each(['visibility', 'expiry', 'dispose'] as const)('cancels retry work on %s', async reason => {
  const f = harness({ bounds: NEAR });
  wind.unavailable.add(f.frames[1]!);
  f.session.update();
  await run(5_000);
  const before = wind.sources.length;
  if (reason === 'visibility') f.state.visible = false;
  else if (reason === 'expiry') f.state.expired = true;
  else f.session.destroy();
  if (reason !== 'dispose') f.session.update();
  await run(120_000);
  expect(wind.sources).toHaveLength(before);
});

it('disposes pending sources automatically at build expiry', async () => {
  wind.deferred = true;
  const f = harness();
  (f.build as { expiresAtMs: number }).expiresAtMs = Date.now() + 5_000;
  f.session.update();
  const source = wind.sources[0]!;
  await run(5_000);
  expect(source.requests[0]!.signal.aborted).toBe(true);
  expect(source.disposed).toBe(1);
  expect(f.session.resident).toBe(false);
  expect(f.session.installed).toBeNull();
});

it('detaches the installed renderer before disposing its source', async () => {
  const f = await installed();
  expect(f.session.installed?.frame).toBe(f.frames[0]);
  wind.events.length = 0;
  f.session.clear();
  expect(wind.events.indexOf('clear')).toBeLessThan(wind.events.indexOf(`dispose:${f.frames[0]}`));
  expect(wind.events).toContain(`dispose:${f.frames[0]}`);
});

it('stages selected wind without publishing and clears old wind synchronously before raster reveal', async () => {
  const f = await installed();
  f.state.selectedFrame = f.frames[1]!;
  f.session.update();
  await run(0);
  const staged = f.session.staged;
  expect([staged?.build?.manifest.buildId, staged?.frame, staged?.height]).toEqual([f.build.manifest.buildId, f.frames[1], 'surface']);
  expect(f.session.installed?.frame).toBe(f.frames[0]);
  const installs = f.field.install.mock.calls.length;
  f.session.showHour({ build: f.build, frame: f.frames[1]! });
  expect(f.field.clear).toHaveBeenCalled();
  expect(f.field.install).toHaveBeenCalledTimes(installs + 1);
  expect(f.session.installed?.frame).toBe(f.frames[1]);
  f.setRaster(f.frames[1]!);
  f.session.reconcile();
  expect(f.session.installed?.frame).toBe(f.frames[1]);
  expect(f.field.install.mock.calls.at(-1)?.[2]).toBe('replace');
});

it('clears installed wind and its point sampler before revealing a cold target', async () => {
  const f = await installed();
  expect(f.session.installed?.frame).toBe(f.frames[0]);
  wind.deferred = true;
  f.state.selectedFrame = f.frames[7]!;
  f.session.update();
  f.field.clear.mockClear();
  expect(typeof f.session.showHour).toBe('function');
  f.session.showHour({ build: f.build, frame: f.frames[7]! });
  expect(f.field.clear).toHaveBeenCalledOnce();
  expect(f.session.installed).toBeNull();
  f.setRaster(f.frames[7]!);
  f.session.reconcile();
  expect(f.session.installed).toBeNull();
});

it('releases a rejected capacity reservation before re-admitting on a real release', async () => {
  const f = harness({ bounds: NEAR });
  wind.capacityFrame = f.frames[1]!;
  f.session.update();
  await run(5_000);
  const rejected = wind.sources.find(source => source.frame === wind.capacityFrame)!;
  expect(rejected).toBeDefined();
  expect(rejected.disposed).toBe(1);
  expect(wind.reserved).toBe(0);
  const attempts = loads(wind.capacityFrame);
  wind.capacityAvailable = true;
  f.cache.onRelease?.();
  await run(5_000);
  expect(loads(wind.capacityFrame)).toBeGreaterThan(attempts);
  expect(wind.reserved).toBe(0);
});

it('retries wind admission after display pressure relief', async () => {
  const f = harness();
  wind.capacityFrame = f.frames[0]!;
  f.relieveDisplay.mockImplementation(() => { wind.capacityAvailable = true; return true; });
  f.session.update();
  await run(1_000);
  expect(f.relieveDisplay).toHaveBeenCalled();
  expect(f.session.ready.get(f.frames[0]!)?.has('surface')).toBe(true);
  expect(wind.reserved).toBe(0);
});

it.each(['numeric', 'speculative'] as const)('settles %s capacity pressure without degrading the display', async kind => {
  const f = harness({ raster: true });
  if (kind === 'numeric') wind.numericLimit = 1;
  else wind.capacityFrame = f.frames[1]!;
  let reliefs = 0;
  f.relieveDisplay.mockImplementation(() => ++reliefs <= 3);
  f.session.update();
  await run(1_000);
  expect(f.session.preparation.limited).toBe(true);
  expect(f.relieveDisplay).not.toHaveBeenCalled();
  const attempts = wind.sources.length;
  await run(20_000);
  expect(wind.sources).toHaveLength(attempts);
  if (kind === 'speculative') expect(f.session.installed?.frame).toBe(f.frames[0]);
});

it('relieves selected shared pressure after a numeric block has cleared', async () => {
  const f = harness();
  wind.numericLimit = 1;
  f.session.update();
  await run(1_000);
  expect(f.session.preparation.limited).toBe(true);
  expect(f.relieveDisplay).not.toHaveBeenCalled();
  wind.numericLimit = 0;
  wind.capacityFrame = f.frames[0]!;
  f.relieveDisplay.mockImplementation(() => { wind.capacityAvailable = true; return true; });
  f.state.height = 500;
  f.session.heightChanged('surface');
  await run(1_000);
  expect(f.relieveDisplay).toHaveBeenCalled();
  expect(f.session.preparation.limited).toBe(false);
});

it('keeps numeric admission blocked when only renderer memory is released', async () => {
  const budget = createPreparationBudget(128 * 1024 * 1024);
  const renderer = budget.reserve('raster', 1024 * 1024)!;
  const f = harness({ budget });
  wind.numericLimit = 1;
  f.session.update();
  await run(1_000);
  const attempts = wind.sources.length;
  expect(f.session.preparation.limited).toBe(true);
  renderer.release();
  await run(1_000);
  expect(f.session.preparation.limited).toBe(true);
  expect(wind.sources).toHaveLength(attempts);
  expect(f.relieveDisplay).not.toHaveBeenCalled();
});

it.each(['numeric cache', 'shared budget'] as const)('reclaims distant retained frames for a cold selection under %s pressure', async kind => {
  const budget = createPreparationBudget(128 * 1024 * 1024), shared = kind === 'shared budget';
  const other = shared ? budget.reserve('other', 104 * 1024 * 1024)! : null;
  wind.numericLimit = (shared ? 128 : 32) * 1024 * 1024;
  const f = harness({ budget: shared ? budget : undefined });
  f.session.update();
  await run(1_000);
  expect(f.session.preparation.limited).toBe(true);
  f.state.selectedFrame = f.frames.at(-1)!;
  f.session.update();
  await run(1_000);
  expect(f.session.current?.frame).toBe(f.state.selectedFrame);
  expect(wind.sources.some(source => source.disposed > 0 && source.frame !== f.state.selectedFrame)).toBe(true);
  f.session.destroy(); other?.release();
  expect(wind.numericUsed).toBe(0);
  expect(budget.used).toBe(0);
});

it.each(['build', 'view'] as const)('cancels obsolete pending work on %s change', async reason => {
  wind.deferred = true;
  const f = harness();
  f.session.update();
  const old = wind.sources[0]!;
  if (reason === 'build') f.state.build = live(fixtureBuild({ buildId: `20260101T000000Z-${'a'.repeat(36)}` }));
  else f.setBounds({ west: 20, east: 21, south: 30, north: 31 });
  f.session.update();
  expect(old.requests[0]!.signal.aborted).toBe(true);
  old.resolve!('ready');
  await run(0);
  expect(f.session.current?.source).not.toBe(old);
  expect(old.disposed).toBeGreaterThan(0);
});

it('does not publish an obsolete late selected completion after the epoch changes', async () => {
  wind.deferred = true;
  const f = harness({ raster: true });
  f.session.update();
  const old = wind.sources[0]!;
  f.state.selectedFrame = f.frames[1]!;
  f.session.update();
  old.resolve!('ready');
  await run(0);
  expect(f.session).toHaveProperty('staged');
  expect(f.session.staged?.frame).not.toBe(f.frames[0]);
  expect(f.field.install).not.toHaveBeenCalled();
});

it('reports overview quality and retains the raw native field for point and barb sampling', async () => {
  wind.overview = true;
  const f = await installed();
  expect(f.publish.quality).toHaveBeenLastCalledWith(true);
  const field = f.field.install.mock.calls.at(-1)?.[0];
  expect(field?.sample(40, 44)).toEqual({ u: 1, v: 2, status: 0 });
  expect(f.session.current?.source.sample(40, 44, 'surface')).toMatchObject({ u: 1, v: 2, status: 'valid' });
});

/** A 40-hour horizon on a low-memory phone whose shown hour follows the selection. */
function horizon(budget?: PreparationBudget) {
  const build = fixtureBuild();
  build.expiresAtMs = Date.now() + 86400000;
  build.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
  const first = build.manifest.frames[0]!;
  build.manifest.frames = Array.from({ length: 40 }, (_, i) => ({ ...first, id: `f${i}`, validTime: new Date(Date.now() + i * 3600000).toISOString() }));
  build.manifest.mapFrameCount = 40;
  const state = { build, selectedFrame: 'f0', height: 'surface' as WindHeight, visible: true, mapReady: true, expired: false, mapFailed: false, aborted: false };
  let bounds = [44, 40, 45, 41];
  const field = { install: vi.fn(), setField: vi.fn(), setPrepared: vi.fn(), clear: vi.fn() };
  const publish = { status: vi.fn(), quality: vi.fn(), displayed: vi.fn(), reservation: vi.fn(), pointWind: vi.fn() };
  const cache = { allocatedBytes: 1024, isBuildUnavailable: () => false, clear: vi.fn(), evictUnreferenced: vi.fn(() => 0), onRelease: null as null | (() => void) };
  const session = createWindSession({ apiBaseUrl: 'https://api.test', lowMemory: true, budget, cache, field,
    map: { getCenter: () => ({ lat: 40.2, lng: 44.5 }), getZoom: () => 8, getBounds: () => ({ getWest: () => bounds[0]!, getSouth: () => bounds[1]!, getEast: () => bounds[2]!, getNorth: () => bounds[3]! }) },
    scheduler: { fetch }, state: () => state,
    shownHour: () => ({ build: state.build, frame: state.selectedFrame }), replacementFailed: () => false,
    publish
  });
  opened.push(session);
  return { session: session as ProposedSession, state, field, cache, publish, setBounds(value: number[]) { bounds = value; } };
}

/** A session whose 40-frame horizon has loaded and prepared, optionally under an 18 kB budget. */
async function settled(budgeted = true) {
  const budget = createPreparationBudget(18_000), f = horizon(budgeted ? budget : undefined);
  f.session.update(); await run(1000);
  return { budget, f };
}

async function resolveHorizon() {
  for (let wave = 0; wave < 12; wave++) {
    for (const source of wind.sources) if (!source.request?.finerThan && !source.settled) source.resolve?.('ready');
    await run(10);
  }
}

it.each(['numeric', 'preparation'] as const)('continues the coarse horizon after an optional %s upgrade fails', async resource => {
  wind.overview = wind.deferred = true;
  const budget = createPreparationBudget(20000), held = budget.reserve('other', 10000)!;
  const f = horizon(budget); f.session.update(); wind.sources[0]!.resolve!('ready');
  await run(150);
  const upgrade = wind.sources.find(source => source.request?.finerThan)!;
  expect(upgrade).toBeDefined();
  upgrade.reject!(new WindCapacityError(undefined, resource));
  await resolveHorizon();
  expect(f.session.preparation).toMatchObject({ promised: 32, ready: 32, limited: false });
  expect(wind.sources.filter(source => source.request?.finerThan)).toHaveLength(1);
  if (resource === 'numeric') { f.cache.allocatedBytes--; f.cache.onRelease?.(); }
  else held.release();
  await run(200);
  expect(wind.sources.filter(source => source.request?.finerThan)).toHaveLength(2);
  held.release();
});

it.each(['return', 'pressure'])('releases distant parked hours first on a detail miss, then handles %s', async next => {
  wind.overview = true;
  const { f } = await settled(false);
  const previous = f.session.installed!.source;
  const neighbour = wind.sources.find(source => source.frame === 'f1')!;
  const distant = wind.sources.find(source => source.frame === 'f2')!;
  f.session.preferFrames(['f0', 'f1']);
  f.setBounds([46, 40, 47, 41]); f.session.update();
  await run(200);
  const shown = f.session.installed!.source;
  expect(shown).not.toBe(previous);
  const miss = async () => {
    const upgrade = wind.sources.find(source => source.request?.finerThan && !source.request.signal.aborted && !source.settled)!;
    upgrade.reject!(new WindCapacityError(undefined, 'numeric'));
    await run(200);
    expect(f.session.installed?.source).toBe(shown);
  };
  await miss();
  expect(distant.disposed).toBe(1);
  expect(neighbour.disposed).toBe(0);
  if (next === 'return') {
    f.setBounds([44, 40, 45, 41]); f.session.update();
    expect(f.session.installed?.source).toBe(previous);
    expect(loads('f1')).toBe(2);
  } else {
    await miss();
    expect(neighbour.disposed).toBe(1);
    const attempts = wind.sources.length;
    await miss();
    expect(wind.sources).toHaveLength(attempts);
  }
});

it.each(['time', 'view', 'build', 'height'] as const)('cancels an upgrade on %s change and ignores its late failure', async change => {
  wind.overview = wind.deferred = true;
  const f = horizon(); f.session.update(); wind.sources[0]!.resolve!('ready');
  await run(150);
  const upgrade = wind.sources.find(source => source.request?.finerThan)!;
  if (change === 'time') f.state.selectedFrame = 'f1';
  else if (change === 'view') f.setBounds([46, 40, 47, 41]);
  else if (change === 'build') f.state.build = { ...f.state.build, manifest: { ...f.state.build.manifest, buildId: `${f.state.build.manifest.buildId}-next` } };
  else { f.state.height = 500; f.session.heightChanged('surface'); }
  f.session.update();
  expect(upgrade.request!.signal.aborted).toBe(true);
  expect(upgrade.disposed).toBeGreaterThan(0);
  upgrade.reject!(new WindCapacityError(undefined, 'numeric'));
  await resolveHorizon();
  expect(f.session.preparation).toMatchObject({ ready: 32, limited: false });
  expect(f.session.installed?.source).not.toBe(upgrade);
});

it('keeps only the latest pending height eligible for installation', async () => {
  const { f } = await settled(false);
  wind.deferredHeights.add(500); wind.deferredHeights.add(1000);
  f.state.height = 500; f.session.heightChanged('surface');
  const old = wind.pending[0]!;
  f.state.height = 1000; f.session.heightChanged(500);
  const current = wind.pending[1]!;
  expect(old.signal.aborted).toBe(true);
  current.resolve(); await run(0);
  expect(f.session.installed?.height).toBe(1000);
  old.resolve(); await run(0);
  expect(f.session.installed?.height).toBe(1000);
  expect(f.session.ready.get('f0')?.has(500)).toBe(false);
});

it('cancels an upgrade preparation when the height changes and ignores its late grid', async () => {
  wind.overview = true;
  const { f } = await settled(false);
  const upgrade = wind.sources.find(source => source.request?.finerThan)!;
  wind.deferredHeights.add('surface');
  upgrade.resolve!('ready'); await run(0);
  const preparation = wind.pending.find(item => item.source === upgrade)!;
  expect(preparation).toBeDefined();
  f.state.height = 500; f.session.heightChanged('surface');
  expect(preparation.signal.aborted).toBe(true);
  expect(upgrade.disposed).toBeGreaterThan(0);
  preparation.resolve(); await run(1000);
  expect(f.session.installed?.source).not.toBe(upgrade);
  expect(f.session.installed?.height).toBe(500);
  expect(f.session.preparation).toMatchObject({ ready: 32, limited: false });
});

it('cancels a parked viewport preparation before its late completion', async () => {
  const { f } = await settled(false);
  wind.deferredHeights.add(500);
  f.state.height = 500; f.session.heightChanged('surface'); const old = wind.pending[0]!;
  wind.deferredHeights.clear(); f.setBounds([46, 40, 47, 41]); f.session.update();
  expect(old.signal.aborted).toBe(true);
  await run(1000); const current = f.session.installed?.source;
  old.resolve(); await run(0);
  expect(f.session.installed?.source).toBe(current);
  expect(f.session.installed?.source).not.toBe(old.source);
});

it('trims historical heights under pressure while preserving every active-height frame', async () => {
  const { budget, f } = await settled();
  f.state.height = 500; f.session.heightChanged('surface'); await run(1000);
  expect(budget.used).toBe(12800);
  f.state.height = 1000; f.session.heightChanged(500); await run(1000);
  expect(f.session.preparation).toMatchObject({ ready: 32, limited: false });
  expect(wind.sources).toHaveLength(32);
  expect(wind.sources.every(source => source.disposed === 0)).toBe(true);
  expect([...f.session.ready.values()].every(heights => heights.has(1000))).toBe(true);
  expect(budget.used).toBe(6400);
});

it('completes source disposal and unsubscription when clearing the field throws', async () => {
  const { budget, f } = await settled();
  f.field.clear.mockImplementation(() => { throw new Error('lost graphics context'); });
  expect(() => f.session.destroy()).toThrow('lost graphics context');
  expect(wind.sources.every(source => source.disposed > 0)).toBe(true);
  expect(budget.used).toBe(0);
  expect(f.cache.onRelease).toBeNull();
  const count = wind.sources.length;
  await run(1000); f.session.update();
  expect(wind.sources).toHaveLength(count);
});

it('contains an async display failure, keeps healthy data and retries on the next intent', async () => {
  const f = horizon();
  f.field.install.mockImplementationOnce(() => { throw new Error('GPU installation failed'); });
  f.session.update(); await run(1000);
  expect(f.field.install).toHaveBeenCalledOnce();
  expect(f.session.installed).toBeNull();
  expect(f.session.preparation).toMatchObject({ ready: 32, limited: false });
  expect(wind.sources).toHaveLength(32);
  expect(wind.sources.every(source => source.disposed === 0)).toBe(true);
  f.session.update();
  expect(f.field.install).toHaveBeenCalledTimes(2);
  expect(f.session.installed?.frame).toBe('f0');
  expect(wind.sources).toHaveLength(32);
});

it('contains a clear failure while an async selected frame replaces the installed frame', async () => {
  wind.deferred = true;
  const f = horizon(); f.session.update(); wind.sources[0]!.resolve!('ready');
  await run(10);
  expect(f.session.installed?.frame).toBe('f0');
  f.state.selectedFrame = 'f1'; f.session.update();
  f.field.clear.mockImplementationOnce(() => { throw new Error('GPU clear failed'); });
  await resolveHorizon();
  expect(f.field.install).toHaveBeenCalledOnce();
  expect(f.session.installed).toBeNull();
  expect(f.session.preparation).toMatchObject({ ready: 32, limited: false });
  expect(wind.sources).toHaveLength(32);
  expect(wind.sources.every(source => source.disposed === 0)).toBe(true);
  f.session.update();
  expect(f.field.install).toHaveBeenCalledTimes(2);
  expect(f.session.installed?.frame).toBe('f1');
});

it('keeps an outgoing viewport source owned when clearing its graphics fails', async () => {
  const { budget, f } = await settled();
  const previous = f.session.installed!.source;
  f.field.clear.mockImplementationOnce(() => { throw new Error('GPU clear failed during pan'); });
  f.setBounds([46, 40, 47, 41]);
  expect(() => f.session.update()).not.toThrow();
  await run(1000);
  expect(f.session.installed?.source).not.toBe(previous);
  expect(f.session.preparation).toMatchObject({ ready: 32, limited: false });
  f.session.destroy();
  expect(wind.sources.every(source => source.disposed > 0)).toBe(true);
  expect(budget.used).toBe(0);
});

it('installs an adopted upgrade when clearing the outgoing graphics fails', async () => {
  wind.overview = true;
  const { budget, f } = await settled();
  const upgrade = wind.sources.find(source => source.request?.finerThan)!;
  expect(f.session.installed?.frame).toBe('f0');
  f.field.clear.mockImplementationOnce(() => { throw new Error('GPU clear failed during upgrade'); });
  upgrade.resolve!('ready'); await run(0);
  expect(f.session.installed?.source).toBe(upgrade);
  expect(f.session.preparation).toMatchObject({ ready: 32, limited: false });
  f.session.destroy();
  expect(budget.used).toBe(0);
});

it.each(['numeric', 'preparation'] as const)('retries %s admission when the first cache eviction frees capacity', async resource => {
  wind.deferred = true;
  const budget = createPreparationBudget(18_000), cached = budget.reserve('unreferenced-wind', 1024)!;
  const f = horizon(budget);
  f.cache.evictUnreferenced.mockImplementationOnce(() => {
    f.cache.allocatedBytes = 0; cached.release(); return 1024;
  });
  f.session.update();
  wind.sources[0]!.reject!(new WindCapacityError(undefined, resource));
  await run(0);
  expect(f.session.preparation.limited).toBe(false);
  expect(wind.sources.filter(source => source.frame === 'f0')).toHaveLength(2);
  await resolveHorizon();
  expect(f.session.preparation).toMatchObject({ ready: 32, limited: false });
  f.session.destroy();
  expect(budget.used).toBe(0);
});

it('keeps a cleared session idle when a completed preparation finalizer is still queued', async () => {
  wind.deferredHeights.add('surface');
  const budget = createPreparationBudget(18_000), f = horizon(budget);
  f.session.update(); await run(0);
  expect(wind.pending).toHaveLength(1);
  wind.pending[0]!.resolve();
  await Promise.resolve();
  f.session.clear();
  await run(1000);
  expect(f.session.resident).toBe(false);
  expect(wind.sources).toHaveLength(1);
  expect(wind.sources[0]!.disposed).toBeGreaterThan(0);
  expect(budget.used).toBe(0);
});

it.each(['height', 'raster'] as const)('contains a graphics clear failure during a %s transition', async transition => {
  const { budget, f } = await settled();
  f.field.clear.mockImplementationOnce(() => { throw new Error('GPU clear failed during transition'); });
  if (transition === 'height') f.state.height = 1500;
  else f.state.selectedFrame = 'f1';
  const change = () => transition === 'height'
    ? f.session.heightChanged('surface')
    : f.session.showHour({ build: f.state.build, frame: f.state.selectedFrame });
  expect(change).not.toThrow();
  await run(1000);
  expect(f.session.installed).toBeNull();
  expect(f.session.preparation).toMatchObject({ ready: 32, limited: false });
  f.session.update();
  expect(f.session.installed).toMatchObject({ frame: f.state.selectedFrame, height: f.state.height });
  expect(wind.sources).toHaveLength(32);
  f.session.destroy(); expect(budget.used).toBe(0);
});

it.each(['clear', 'destroy'] as const)('does not revive a session when graphics installation calls %s', async action => {
  const budget = createPreparationBudget(18_000), f = horizon(budget);
  f.field.install.mockImplementationOnce(() => f.session[action]());
  f.session.update(); await run(1000);
  expect([f.session.installed === null, f.session.displayed, f.session.resident]).toEqual([true, false, false]);
  expect(f.publish.displayed).toHaveBeenLastCalledWith(false);
  expect(f.publish.status).toHaveBeenLastCalledWith('unavailable');
  expect(wind.sources).toHaveLength(1);
  expect(wind.sources.every(source => source.disposed > 0)).toBe(true);
  expect(budget.used).toBe(0);
  if (action === 'destroy') expect(f.cache.onRelease).toBeNull();
});

it('warms the horizon in the order of the app frame intent', async () => {
  const f = harness(), hint = [f.frames[0]!, ...f.frames.slice(1).reverse()];
  f.session.preferFrames(hint);
  f.session.update();
  await run(1_200);
  expect(wind.sources.slice(0, 3).map(source => source.requests[0]!.frame)).toEqual(hint.slice(0, 3));
});

it.each(['range', 'numeric'] as const)('settles on a bounded admitted window under %s capacity, preparing what it loaded', async kind => {
  wind.numericLimit = 3 * wind.numericChunk; wind.numericError = kind;
  const f = harness({ bounds: ARMENIA, zoom: 10 });
  f.session.update();
  await run(20_000);
  const attempts = requests(), loaded = wind.sources.filter(source => source.numeric > 0).map(source => source.frame);
  expect(attempts).toBeLessThanOrEqual(7);
  expect(f.session.preparation).toMatchObject({ promised: 8, admitted: 3, limited: true });
  expect(new Set(wind.preparations.map(([frame]) => frame))).toEqual(new Set(loaded));
  await run(20_000);
  expect(requests()).toBe(attempts);
});

it('resumes expansion after an explicit clear releases the admitted window', async () => {
  wind.numericLimit = 3 * wind.numericChunk; wind.numericError = 'range';
  const f = harness({ bounds: ARMENIA, zoom: 10 });
  f.session.update();
  await run(10_000);
  const first = requests();
  f.session.clear();
  f.session.update();
  await run(10_000);
  expect(requests()).toBeGreaterThan(first);
  expect(f.session.preparation.limited).toBe(true);
});

it('resumes useful preparation after a real cache release while the admitted window stays bounded', async () => {
  // A separate owner holds one cache entry until the first window has settled; disposed entries stay until evicted.
  wind.numericLimit = 3 * wind.numericChunk; wind.numericError = 'range'; wind.evictable = true; wind.numericUsed = wind.numericChunk;
  const f = harness({ bounds: ARMENIA, zoom: 10 });
  f.session.update();
  await run(20_000);
  const before = requests();
  expect(before).toBeLessThanOrEqual(7);
  expect(f.session.preparation).toMatchObject({ admitted: 2, ready: 2, limited: true });
  expect(wind.unreferenced).toBe(0);
  await run(20_000);
  expect(requests()).toBe(before);
  wind.unreferenced += wind.numericChunk;
  f.cache.onRelease?.();
  await run(20_000);
  expect(requests()).toBeGreaterThan(before);
  expect(f.session.preparation).toMatchObject({ admitted: 3, ready: 3, limited: true });
  const after = requests();
  await run(20_000);
  expect(requests()).toBe(after);
  expect(wind.numericUsed).toBe(wind.numericLimit);
  f.session.destroy(); f.cache.evictUnreferenced();
  expect(wind.numericUsed).toBe(0);
});

it('treats a full request queue as capacity pressure rather than a failed hour', async () => {
  wind.deferred = true;
  const f = harness();
  f.session.update();
  await run(0);
  wind.sources[0]!.reject!(new ForecastCapacityError('queue-full', 'Forecast request queue is full'));
  await run(0);
  expect(f.session.failed.size).toBe(0);
  expect(f.session.preparation.limited).toBe(true);
  f.session.destroy();
});
