import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'preact-render-to-string';
import { signal } from '@preact/signals';
import { Window, type HTMLButtonElement as TestButton } from 'happy-dom';
import type { ModelId } from '@av/contracts/publication';
import type { PackState } from '../../app/pack-wiring';
import { heldBoxes, RowState, scrim, shade, StorageStatus, through } from './pack-panel';
import { KEEP_TEXT } from './ios-keep';
import { KeepNote } from './keep-note';
import { AIRSPACE_TAG } from '../airspace/airspace-release';
import { SITE_TILES } from '@av/client/site-version';
import type { Pack, PackBuild } from '@av/packs/store';
import type { Packs, PacksState } from '@av/packs/session';

describe('Safari keep line', () => {
  it('is one short line that says what to do', () => {
    expect(KEEP_TEXT).toBe('Add to Home Screen, download there');
    expect(KEEP_TEXT.length).toBeLessThanOrEqual(40);
  });
  it('renders the line, or nothing', () => {
    const html = renderToString(<KeepNote shown />);
    expect(html).toContain(KEEP_TEXT);
    expect(html).toContain('data-tone="warn"');
    expect(renderToString(<KeepNote shown={false} />)).toBe('');
  });
});

describe('through formatter memoization', () => {
  it('reuses cached Intl.DateTimeFormat instances per timezone, defaults undefined to UTC, and stays bounded at 32 entries', () => {
    const utcDefault = through();
    expect(through(undefined)).toBe(utcDefault);
    expect(through('UTC')).toBe(utcDefault);
    expect(utcDefault.format(Date.parse('2026-12-24T00:00:00.000Z'))).toContain('UTC');

    const paris = through('Europe/Paris');
    expect(through('Europe/Paris')).toBe(paris);
    expect(paris).not.toBe(utcDefault);
    expect(paris.format(Date.parse('2026-12-24T00:00:00.000Z'))).toContain('01:00');

    // Fill beyond the 32-entry cap with valid IANA zones; oldest entry is evicted so cache stays bounded.
    const zones = [
      'Pacific/Midway', 'Pacific/Honolulu', 'America/Anchorage', 'America/Los_Angeles', 'America/Denver',
      'America/Chicago', 'America/New_York', 'America/Halifax', 'America/Sao_Paulo', 'Atlantic/Azores',
      'Europe/London', 'Europe/Berlin', 'Europe/Zurich', 'Europe/Athens', 'Europe/Helsinki', 'Europe/Moscow',
      'Asia/Dubai', 'Asia/Karachi', 'Asia/Kolkata', 'Asia/Dhaka', 'Asia/Bangkok', 'Asia/Singapore',
      'Asia/Shanghai', 'Asia/Tokyo', 'Asia/Seoul', 'Australia/Adelaide', 'Australia/Sydney', 'Pacific/Auckland',
      'Pacific/Fiji', 'Africa/Cairo', 'Africa/Johannesburg', 'America/Argentina/Buenos_Aires', 'America/Toronto'
    ];
    for (const zone of zones) expect(through(zone)).toBeInstanceOf(Intl.DateTimeFormat);
    // After 33 distinct zones, the earlier UTC entry was evicted and a fresh instance is constructed.
    const utcRefreshed = through('UTC');
    expect(utcRefreshed).not.toBe(utcDefault);
    expect(through()).toBe(utcRefreshed);
  });
});

describe('shade and scrim alignment with served run (#699)', () => {
  const now = Date.parse('2026-12-03T14:00:00.000Z');
  const build = (patch: Partial<PackBuild>): PackBuild => ({
    model: 'gfs', buildId: 'gfs-00z', cycle: '2026-12-03T00:00:00.000Z', throughMs: now + 86_400_000, held: true, verified: true, ...patch
  });
  const pack = (id: string, bounds: Pack['bounds'], builds: PackBuild[], extra: Partial<Pack> = {}): Pack => ({
    id, name: id, bounds, detail: [], whole: true, airspaceTag: AIRSPACE_TAG, siteVersion: SITE_TILES.version, createdAt: 0, builds, ...extra
  });
  const contains = (collection: GeoJSON.FeatureCollection, lon: number, lat: number): boolean =>
    collection.features.some(feature => {
      const ring = (feature.geometry as GeoJSON.Polygon).coordinates[0]!;
      const [west, south] = ring[0]!, [east, north] = ring[2]!;
      return lon > west && lon < east && lat > south && lat < north;
    });

  it('excludes a 12Z-only route pack from shade and dims it in scrim when two launch packs hold 00Z', () => {
    const gfs00 = build({ buildId: 'gfs-00z', cycle: '2026-12-03T00:00:00.000Z' });
    const gfs12 = build({ buildId: 'gfs-12z', cycle: '2026-12-03T12:00:00.000Z' });
    const launchA = pack('site:a', [6, 45, 7, 46], [gfs00]);
    const launchB = pack('site:b', [8, 45, 9, 46], [gfs00]);
    const route = pack('route', [10, 46, 11, 47], [gfs12]);
    const all = [launchA, launchB, route];

    const shaded = shade(all, now);
    expect(contains(shaded, 6.5, 45.5)).toBe(true);
    expect(contains(shaded, 8.5, 45.5)).toBe(true);
    expect(contains(shaded, 10.5, 46.5)).toBe(false);

    const dimmed = scrim(all, now, 'gfs');
    expect(contains(dimmed, 6.5, 45.5)).toBe(false);
    expect(contains(dimmed, 8.5, 45.5)).toBe(false);
    expect(contains(dimmed, 10.5, 46.5)).toBe(true);
    expect(heldBoxes(all, now, 'gfs')).toEqual([launchA.bounds, launchB.bounds]);
  });

  it('handles same-cycle corrections, moved packs with covered, and multi-model packs by active model', () => {
    const gfs12a = build({ buildId: 'gfs-12z-a', cycle: '2026-12-03T12:00:00.000Z', heldAt: 1 });
    const gfs12b = build({ buildId: 'gfs-12z-b', cycle: '2026-12-03T12:00:00.000Z', heldAt: 2 });
    const c1 = pack('c1', [0, 0, 1, 1], [gfs12a]);
    const c2 = pack('c2', [2, 0, 3, 1], [gfs12a]);
    const c3 = pack('c3', [4, 0, 5, 1], [gfs12b]);
    expect(contains(shade([c1, c2, c3], now), 4.5, 0.5)).toBe(false);
    expect(contains(scrim([c1, c2, c3], now, 'gfs'), 4.5, 0.5)).toBe(true);

    // Moved pack holding the served run alongside a newer run keeps its pre-move covered box undimmed.
    const gfs18 = build({ buildId: 'gfs-18z', cycle: '2026-12-03T18:00:00.000Z', heldAt: 3 });
    const moved = pack('moved', [6, 0, 7, 1], [gfs12a, gfs18], { covered: [5, 0, 6, 1], moved: false });
    const movedScrim = scrim([c1, moved], now, 'gfs');
    expect(contains(movedScrim, 5.5, 0.5)).toBe(false);
    expect(contains(movedScrim, 6.5, 0.5)).toBe(true);

    // Multi-model pack: active map model icon-eu holds its served run while gfs lags/differs.
    const icon00 = build({ model: 'icon-eu', buildId: 'icon-00z', cycle: '2026-12-03T00:00:00.000Z' });
    const launchA = pack('site:a', [6, 45, 7, 46], [gfs12a, icon00]);
    const launchB = pack('site:b', [8, 45, 9, 46], [gfs12a, icon00]);
    const mixed = pack('route', [10, 46, 11, 47], [gfs18, icon00]);
    const multi = [launchA, launchB, mixed];

    expect(contains(scrim(multi, now, 'icon-eu'), 10.5, 46.5)).toBe(false);
    expect(contains(scrim(multi, now, 'gfs'), 10.5, 46.5)).toBe(true);
    expect(contains(scrim(multi, now, null), 10.5, 46.5)).toBe(true);
    expect(contains(shade(multi, now), 10.5, 46.5)).toBe(false);
  });
});

describe('RowState', () => {
  const initial = Date.parse('2026-12-03T12:00:00.000Z');
  const sixHoursLater = initial + 6 * 3_600_000;
  const makeState = (packs: readonly Pack[]): PacksState => ({
    packs,
    active: null,
    pass: null,
    busy: false,
    failed: null,
    usage: null,
    quota: null,
    persisted: null
  });

  it('marks a retained row and shows its age; a fresh row carries no mark', () => {
    const run = { model: 'gfs', buildId: 'gfs-12z', cycle: '2026-12-03T12:00:00.000Z', throughMs: sixHoursLater + 72 * 3_600_000, held: true, verified: true, heldAt: initial } as const;
    const pack = (retained: boolean): Pack => ({
      id: 'alps', name: 'Alps', bounds: [6, 45, 7, 46], detail: [], createdAt: initial, whole: true, map: true, syncedAt: initial, checkedAt: sixHoursLater,
      builds: [retained ? { ...run, retained } : { ...run, heldAt: sixHoursLater }]
    });
    const row = (value: Pack) => renderToString(<RowState pack={value} state={makeState([value])} status="whole" now={sixHoursLater} onRetry={() => {}} />);
    expect(row(pack(true))).toContain('data-retained');
    expect(row(pack(true))).toContain('6 h ago');
    expect(row(pack(false))).not.toContain('data-retained');
  });
});

describe('space check and persistence reporting', () => {
  it('renders storage bar and persistence status, including when usage is unavailable', () => {
    expect(renderToString(<StorageStatus usage={null} quota={null} persisted={null} failed={null} />)).toBe('');

    const persistentHtml = renderToString(<StorageStatus usage={12_000_000} quota={100_000_000} persisted={true} failed={null} />);
    expect(persistentHtml).toContain('12 MB');
    expect(persistentHtml).toContain('Persistent');
    expect(persistentHtml).toContain('data-persisted');
    expect(persistentHtml).not.toContain('data-tone="warn"');

    const temporaryHtml = renderToString(<StorageStatus usage={12_000_000} quota={100_000_000} persisted={false} failed={null} />);
    expect(temporaryHtml).toContain('12 MB');
    expect(temporaryHtml).toContain('Temporary');
    expect(temporaryHtml).toContain('data-tone="warn"');

    // Safari < 17 missing storage.estimate still surfaces persistence status without a progress bar.
    const noEstimateHtml = renderToString(<StorageStatus usage={null} quota={null} persisted={false} failed={null} />);
    expect(noEstimateHtml).toContain('Temporary');
    expect(noEstimateHtml).not.toContain('<progress');
  });
});

describe('createPackSession expiry and resume refresh (#706)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock('@av/packs/session');
    vi.doUnmock('@av/packs/inventory');
    vi.resetModules();
  });

  const contains = (collection: GeoJSON.FeatureCollection, lon: number, lat: number): boolean =>
    collection.features.some(feature => {
      const ring = (feature.geometry as GeoJSON.Polygon).coordinates[0]!;
      const [west, south] = ring[0]!, [east, north] = ring[2]!;
      return lon > west && lon < east && lat > south && lat < north;
    });

  const makePack = (id: string, name: string, bounds: Pack['bounds'], builds: PackBuild[], createdAt: number): Pack => ({
    id,
    name,
    bounds,
    detail: [],
    createdAt,
    whole: true,
    map: true,
    syncedAt: createdAt,
    checkedAt: createdAt,
    airspaceTag: AIRSPACE_TAG,
    siteVersion: SITE_TILES.version,
    builds
  });

  async function mountSession(options: {
    now: number;
    packs: readonly Pack[];
    online?: boolean;
    connection?: { saveData?: boolean; effectiveType?: string; type?: string };
    model?: ModelId | null;
    storage?: Record<string, string>;
    add?: Packs['add'];
  }) {
    vi.useFakeTimers();
    vi.setSystemTime(options.now);
    vi.resetModules();

    const dom = new Window({ url: 'https://preview.example/' });
    const doc = dom.document;
    const root = doc.createElement('div');
    const host = doc.createElement('div');
    host.id = 'packs-host';
    root.append(host);
    const mapContainer = doc.createElement('div');
    doc.body.append(root, mapContainer);

    const stored = new Map<string, string>([['av.packs', '1'], ...Object.entries(options.storage ?? {})]);
    const localStorage = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value); },
      removeItem: (key: string) => { stored.delete(key); }
    };
    const nav = {
      userAgent: 'Mozilla/5.0',
      maxTouchPoints: 0,
      onLine: options.online ?? false,
      ...(options.connection ? { connection: options.connection } : {}),
      serviceWorker: {
        controller: {},
        ready: Promise.resolve({}),
        getRegistration: async () => ({ active: {} })
      },
      locks: {},
      storage: {},
      wakeLock: { request: async () => ({ release: async () => {} }) }
    };

    vi.stubGlobal('window', dom);
    vi.stubGlobal('document', doc);
    vi.stubGlobal('navigator', nav);
    vi.stubGlobal('localStorage', localStorage);
    vi.stubGlobal('caches', {});
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));

    const packsState = signal<PacksState>({
      packs: options.packs,
      active: null,
      pass: null,
      busy: false,
      failed: null,
      usage: null,
      quota: null,
      persisted: null
    });
    const sync = vi.fn(async () => {});
    const addPoint = vi.fn(async () => {});
    const estimate = vi.fn<Packs['estimate']>(async () => ({ map: 0, weather: 0, headroom: 0, points: [], builds: [] }));
    const dispose = vi.fn();

    vi.doMock('@av/packs/session', () => ({
      followsSaved: (pack: Pick<Pack, 'id'>) => pack.id === 'route' || pack.id.startsWith('site:'),
      createPacks: (): Packs => ({
        state: () => packsState.value,
        subscribe: listener => { packsState.subscribe(listener); },
        pointSize: vi.fn(async () => 100),
        addPoint,
        estimate,
        add: options.add ?? vi.fn(async () => {}),
        launch: vi.fn(async () => {}),
        progress: () => null,
        remove: vi.fn(async () => {}),
        sync,
        cancel: vi.fn(),
        retitle: vi.fn(async () => {}),
        dispose
      })
    }));

    const sources = new Map<string, { data: GeoJSON.FeatureCollection; setData: ReturnType<typeof vi.fn> }>();
    const paint = new Map<string, Record<string, unknown>>();
    const listeners = new Map<string, Set<() => void>>();
    const addListener = (event: string, fn: () => void) => {
      let set = listeners.get(event);
      if (!set) listeners.set(event, set = new Set());
      set.add(fn);
    };
    const fakeMap = {
      getContainer: () => mapContainer,
      getBearing: () => 0,
      project: ([lon, lat]: [number, number]) => ({ x: lon * 100, y: -lat * 100 }),
      unproject: ([x, y]: [number, number]) => ({ lng: x / 100, lat: -y / 100 }),
      getSource: (id: string) => sources.get(id),
      addSource: (id: string, spec: { data: GeoJSON.FeatureCollection }) => {
        const entry = {
          data: spec.data,
          setData: vi.fn((next: GeoJSON.FeatureCollection) => { entry.data = next; })
        };
        sources.set(id, entry);
      },
      addLayer: () => {},
      moveLayer: () => {},
      setPaintProperty: (layer: string, prop: string, value: unknown) => {
        const entry = paint.get(layer) ?? {};
        entry[prop] = value;
        paint.set(layer, entry);
      },
      fitBounds: () => {},
      on: addListener,
      off: (event: string, fn: () => void) => { listeners.get(event)?.delete(fn); },
      once: (event: string, fn: () => void) => {
        const wrapped = () => { listeners.get(event)?.delete(wrapped); fn(); };
        addListener(event, wrapped);
      },
      emit: (event: string) => { for (const fn of [...(listeners.get(event) ?? [])]) fn(); }
    };

    const panelMod = await import('./pack-panel');
    const wiringMod = await import('../../app/pack-wiring');

    let lastProgress: {
      fraction: number | null;
      stopped: boolean;
      held: boolean;
      states: ReadonlyMap<string, PackState>;
      models: ReadonlySet<ModelId>;
    } | null = null;

    const activeModel = options.model !== undefined ? signal<ModelId | null>(options.model) : undefined;
    const progress = (fraction: number | null, stopped: boolean, held: boolean, states: ReadonlyMap<string, PackState>, models: ReadonlySet<ModelId>) => {
      lastProgress = { fraction, stopped, held, states, models };
    };

    return {
      panelMod,
      wiringMod,
      dom,
      doc,
      root,
      host,
      stored,
      mapContainer,
      fakeMap,
      sources,
      paint,
      packsState,
      addPoint,
      estimate,
      sync,
      dispose,
      activeModel,
      progress,
      get lastProgress() { return lastProgress!; }
    };
  }

  it('previews local model horizons and planned points from one estimate, then hides them offline', async () => {
    const env = await mountSession({ now: Date.now(), packs: [], online: true });
    const session = env.panelMod.createPackSession({
      root: env.root as unknown as HTMLElement, map: env.fakeMap as never, launch: () => ({ name: 'Col des Frêtes' }), zone: () => 'Europe/Paris',
      launches: () => ({ saved: [], recent: [] }), opened: () => {}, progress: env.progress, hint: () => {}
    });
    env.estimate.mockResolvedValueOnce({
      map: 7e6, weather: 37e6, headroom: 37e6, points: [{ lat: 45.85, lon: 6.2 }],
      builds: [{ model: 'gfs', throughMs: Date.parse('2026-12-24T00:00Z') }]
    });
    session.toggle();
    env.host.querySelector('.packs-frame')!.getBoundingClientRect = () => new env.dom.DOMRect(0, 0, 100, 100);
    env.fakeMap.emit('moveend');
    await vi.advanceTimersByTimeAsync(400);
    const preview = env.host.querySelector('.packs-size')!.querySelector('details')!;
    expect(preview.querySelector('summary')?.textContent).toContain('1 Windgram');
    preview.open = true;
    preview.dispatchEvent(new env.dom.Event('toggle'));
    await vi.advanceTimersByTimeAsync(1);
    expect(preview.textContent).toContain('Planned · 1 Windgram');
    expect(preview.textContent).toContain('Col des Frêtes');
    expect(preview.textContent).toContain('GFS');
    expect(preview.querySelector('time')?.textContent).toContain('01:00');
    expect(preview.textContent).not.toContain('Ready');
    expect(env.estimate).toHaveBeenCalledTimes(1);
    env.dom.dispatchEvent(new env.dom.Event('offline'));
    await vi.advanceTimersByTimeAsync(1);
    expect(env.host.querySelector('.packs-plan')).toBeNull();
    env.fakeMap.emit('remove');
  });

  it('dims the old estimate as movement starts and drops it if the new estimate fails', async () => {
    const env = await mountSession({ now: Date.now(), packs: [], online: true });
    const session = env.panelMod.createPackSession({
      root: env.root as unknown as HTMLElement, map: env.fakeMap as never, launch: () => null,
      launches: () => ({ saved: [], recent: [] }), opened: () => {}, progress: env.progress, hint: () => {}
    });
    session.toggle();
    env.host.querySelector('.packs-frame')!.getBoundingClientRect = () => new env.dom.DOMRect(0, 0, 100, 100);
    const badge = env.host.querySelector('.packs-size')!;
    env.fakeMap.emit('moveend');
    await vi.advanceTimersByTimeAsync(400);
    expect(badge.textContent).toContain('0 MB');
    expect(badge.textContent).toContain('0 Windgrams');
    expect(badge.hasAttribute('data-stale')).toBe(false);
    env.fakeMap.emit('movestart');
    await vi.advanceTimersByTimeAsync(1);
    expect(badge.hasAttribute('data-stale')).toBe(true);
    expect(badge.querySelector('.packs-plan')).toBeNull();
    env.estimate.mockRejectedValueOnce(new Error('offline'));
    env.fakeMap.emit('moveend');
    await vi.advanceTimersByTimeAsync(300);
    expect(env.estimate).toHaveBeenCalledTimes(1);
    expect(badge.hasAttribute('data-stale')).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(badge.textContent).toBe('');
    env.fakeMap.emit('remove');
  });

  it('offers Update all when a moved route awaits another area, leaving an ordinary Retry scoped', async () => {
    const now = Date.now();
    const old = { model: 'gfs', buildId: 'old', held: true, verified: true, cycle: new Date(now - 3600000).toISOString(), throughMs: now + 3600000 };
    const next = { ...old, buildId: 'new', cycle: new Date(now).toISOString(), previous: false };
    const peer = makePack('peer', 'Alps', [6, 45, 7, 46], [old], now);
    const route = { ...makePack('route', 'Route', [8, 45, 9, 46], [{ ...old, previous: true }, next], now), covered: peer.bounds };
    const env = await mountSession({ now, packs: [route, peer], online: true });
    const session = env.panelMod.createPackSession({
      root: env.root as unknown as HTMLElement, map: env.fakeMap as never, launch: () => null,
      launches: () => ({ saved: [], recent: [] }), opened: () => {}, progress: env.progress, hint: () => {}
    });
    env.mapContainer.querySelector<TestButton>('[aria-label="Retry Route"]')!.click();
    expect(env.host.querySelector('details')!.open).toBe(true);
    expect(env.host.querySelector('.packs-transfer')).toBeNull();
    expect(env.sync).not.toHaveBeenCalled();
    const update = env.host.querySelector<TestButton>('button.packs-state')!;
    expect(update.textContent).toBe('Update all');
    update.click();
    expect(env.sync).toHaveBeenCalledWith(expect.anything(), true, undefined);
    env.packsState.value = { ...env.packsState.value, packs: [{ ...route, moved: true, whole: false }, peer] };
    await vi.advanceTimersByTimeAsync(200);
    env.host.querySelector<TestButton>('[aria-label="Retry Route"]')!.click();
    expect(env.sync).toHaveBeenLastCalledWith(expect.anything(), true, 'route');
    session.toggle();
    env.fakeMap.emit('remove');
  });

  it('recalculates the selected area when a manual download reconnects', async () => {
    const now = Date.now();
    const env = await mountSession({ now, packs: [makePack('alps', 'Alps', [6, 45, 7, 46], [], now)] });
    const session = env.panelMod.createPackSession({
      root: env.root as unknown as HTMLElement, map: env.fakeMap as never, launch: () => null,
      launches: () => ({ saved: [], recent: [] }), opened: () => {}, progress: env.progress, hint: () => {}
    });
    session.toggle();
    const select = env.host.querySelector('select')!;
    const list = env.host.querySelector('details')!;
    list.open = true;
    list.dispatchEvent(new env.dom.Event('toggle'));
    select.value = 'manual';
    select.dispatchEvent(new env.dom.Event('change', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(200);
    const transfer = env.host.querySelector('.packs-transfer')!;
    expect(transfer.textContent).toContain('—');
    env.dom.dispatchEvent(new env.dom.Event('online'));
    await vi.advanceTimersByTimeAsync(200);
    expect(env.host.querySelector('.packs-transfer')?.textContent).toContain('0 MB');
    expect(env.sync).not.toHaveBeenCalled();
    env.fakeMap.emit('remove');
  });

  it('counts completed Windgrams and retries only the queued point after reconnect', async () => {
    const now = Date.now(), point = { lat: 45.2, lon: 6.2 };
    const run = { model: 'gfs', buildId: 'current', held: true, verified: true, cycle: new Date(now).toISOString(), throughMs: now + 3600000 };
    const pack = { ...makePack('area', 'Alps', [6, 45, 7, 46], [run], now), points: [point] };
    vi.doMock('@av/packs/inventory', async original => ({
      ...await original<typeof import('@av/packs/inventory')>(),
      inventory: async () => [{ point, models: [{ ...run, status: 'Queued' }] }]
    }));
    const queued = { ...pack, pointGaps: new Map([['current', ['45.2,6.2']]]) };
    const env = await mountSession({ now, packs: [queued] });
    const session = env.panelMod.createPackSession({
      root: env.root as unknown as HTMLElement, map: env.fakeMap as never, launch: () => null, pin: () => point,
      launches: () => ({ saved: [], recent: [] }), opened: () => {}, progress: env.progress, hint: () => {}
    });
    session.toggle();
    const retry = () => env.host.querySelector<TestButton>('.packs-windgrams button');
    expect(env.host.querySelector('.packs-list small')?.textContent).toContain('0 Windgrams');
    env.host.querySelector<TestButton>('.packs-list button')!.click();
    await vi.advanceTimersByTimeAsync(200);
    expect(retry()?.disabled).toBe(true);
    env.dom.dispatchEvent(new env.dom.Event('online'));
    await vi.advanceTimersByTimeAsync(200);
    expect(retry()?.disabled).toBe(false);
    retry()!.click();
    expect(env.addPoint).toHaveBeenCalledWith('area', point);
    env.packsState.value = { ...env.packsState.value, packs: [pack] };
    await vi.advanceTimersByTimeAsync(200);
    expect(env.host.querySelector('.packs-list small')?.textContent).toContain('1 Windgram');
    expect(retry()).toBeNull();
    env.fakeMap.emit('remove');
  });

  it('shows the held Windgram count beside the area', async () => {
    const pack = { ...makePack('area', 'Alps', [6, 45, 7, 46], [], 0), points: [{ lat: 45.2, lon: 6.2 }] };
    const env = await mountSession({ now: Date.now(), packs: [pack] });
    const session = env.panelMod.createPackSession({
      root: env.root as unknown as HTMLElement, map: env.fakeMap as never, launch: () => null,
      launches: () => ({ saved: [], recent: [] }), opened: () => {}, progress: env.progress, hint: () => {}
    });
    session.toggle();
    expect(env.host.querySelector('.packs-list small')?.textContent).toContain('1 Windgram');
    expect(env.host.querySelector('.packs-list small')?.textContent).not.toContain('Route ·');
    env.fakeMap.emit('remove');
  });

  it('discloses capped route-day horizon tersely in both the frame estimate and held pack card (#1692)', async () => {
    const now = Date.parse('2026-12-28T12:00:00.000Z');
    const truncatedPack = makePack('alps-250', 'Alps 250', [6, 45, 9, 47], [{
      model: 'icon-ch2',
      buildId: 'ch2-12z',
      cycle: '2026-12-28T12:00:00.000Z',
      throughMs: now + 72 * 3_600_000,
      held: true, verified: true,
      heldAt: now,
      routeDays: { held: 1, total: 4, throughMs: now + 15 * 3_600_000 }
    }], now);
    const shortPack = makePack('alps-short', 'Alps Short', [6, 45, 9, 47], [{
      model: 'icon-ch2',
      buildId: 'ch2-12z',
      cycle: '2026-12-28T12:00:00.000Z',
      throughMs: now + 72 * 3_600_000,
      held: true, verified: true,
      heldAt: now,
      routeDays: { held: 1, total: 4, throughMs: now + 6 * 3_600_000 }
    }], now);
    const elapsedPack = makePack('alps-elapsed', 'Alps Elapsed', [6, 45, 9, 47], [{
      model: 'icon-ch2',
      buildId: 'ch2-12z',
      cycle: '2026-12-28T12:00:00.000Z',
      throughMs: now + 72 * 3_600_000,
      held: true, verified: true,
      heldAt: now,
      routeDays: { held: 1, total: 4, throughMs: now - 3_600_000 }
    }], now);
    const fullPack = makePack('alps-150', 'Alps 150', [6.5, 45.5, 8, 46.5], [{
      model: 'icon-ch2',
      buildId: 'ch2-12z',
      cycle: '2026-12-28T12:00:00.000Z',
      throughMs: now + 72 * 3_600_000,
      held: true, verified: true,
      heldAt: now
    }], now);
    const line = [{ lat: 46, lon: 7 }, { lat: 46.5, lon: 7.5 }];
    const env = await mountSession({ now, packs: [truncatedPack, { ...shortPack, line }, elapsedPack, fullPack], online: true });
    const session = env.panelMod.createPackSession({
      root: env.root as unknown as HTMLElement, map: env.fakeMap as never, launch: () => null, zone: () => 'Europe/Zurich',
      launches: () => ({ saved: [], recent: [] }), opened: () => {}, progress: env.progress, hint: () => {}
    });
    env.estimate.mockResolvedValueOnce({
      map: 12e6,
      weather: 64e6,
      headroom: 64e6,
      points: [],
      routeDays: { held: 1, total: 4, throughMs: now + 15 * 3_600_000 },
      builds: [
        { model: 'icon-ch2', throughMs: now + 72 * 3_600_000, routeDays: { held: 1, total: 4, throughMs: now + 15 * 3_600_000 } },
        { model: 'gfs', throughMs: now + 96 * 3_600_000 }
      ]
    });
    session.toggle();
    env.host.querySelector('.packs-frame')!.getBoundingClientRect = () => new env.dom.DOMRect(0, 0, 100, 100);
    env.fakeMap.emit('moveend');
    await vi.advanceTimersByTimeAsync(400);

    // Pre-download estimate shows terse `Route 1 d` in summary (no inner middot), route glyph in compact, and `Route → <time>` in popover.
    const preview = env.host.querySelector('.packs-size')!.querySelector('details')!;
    expect(preview.querySelector('summary')?.textContent).toContain('Route 1 d');
    expect(preview.querySelector('summary')?.textContent).not.toContain('Route ·');
    expect(preview.querySelectorAll('.packs-compact svg.glyph')).toHaveLength(3);
    expect(preview.querySelector('.packs-compact')?.textContent).toContain('1 d');
    preview.open = true;
    preview.dispatchEvent(new env.dom.Event('toggle'));
    await vi.advanceTimersByTimeAsync(1);
    expect(preview.textContent).toContain('Planned · 0 Windgrams · Route 1 d');
    expect(preview.textContent).toContain('ICON-CH2 · Route →');
    expect(preview.textContent).not.toContain('GFS · Route');

    // Held pack cards show a dedicated second <small> line: `Route 1 d`, `Route 6 h` (< 12 h), `No route` (past throughMs), and omitted when uncapped.
    const items = [...env.host.querySelectorAll('.packs-list > li')];
    const smalls = (name: string) => [...items.find(el => el.textContent?.includes(name))!.querySelectorAll('small')].map(el => el.textContent);
    expect(smalls('Alps 250')).toEqual([expect.stringContaining('Windgram'), 'Route 1 d']);
    expect(smalls('Alps Short')).toEqual([expect.stringContaining('Windgram'), 'Route 6 h']);
    expect(smalls('Alps Elapsed')).toEqual([expect.stringContaining('Windgram'), 'No route']);
    expect(smalls('Alps 150')).toHaveLength(1);
    expect(env.lastProgress.states.get(shortPack.id)?.noRoute).toBe(false);
    await vi.advanceTimersByTimeAsync(6 * 3_600_000);
    expect(smalls('Alps Short')[1]).toBe('No route');
    expect(env.lastProgress.states.get(shortPack.id)?.noRoute).toBe(true);
    expect(smalls('Alps 250')[1]).toBe('Route 9 h');
    env.fakeMap.emit('remove');
  });

  it('shows Manual without Wi-Fi when the browser cannot detect Wi-Fi, preserves stored wifi, and shows all options when type is reported', async () => {
    const env = await mountSession({ now: Date.now(), packs: [], online: true });
    const session = env.panelMod.createPackSession({
      root: env.root as unknown as HTMLElement, map: env.fakeMap as never, launch: () => null,
      launches: () => ({ saved: [], recent: [] }), opened: () => {}, progress: env.progress, hint: () => {}
    });
    session.toggle();
    const select = env.host.querySelector('select')!;
    expect([...select.options].map(option => option.value)).toEqual(['manual', 'any']);
    expect(select.value).toBe('manual');
    await session.sync();
    expect(env.sync).not.toHaveBeenCalled();
    await session.retry();
    expect(env.sync).toHaveBeenCalledWith(expect.anything(), true, undefined);
    select.value = 'any';
    select.dispatchEvent(new env.dom.Event('change', { bubbles: true }));
    expect((await import('./pack-policy')).syncPolicy()).toBe('any');
    expect(env.sync).toHaveBeenCalledWith(expect.anything(), false, undefined);
    env.sync.mockClear();
    env.dom.dispatchEvent(new env.dom.Event('online'));
    expect(env.sync).toHaveBeenCalledOnce();
    env.fakeMap.emit('remove');
    env.dom.dispatchEvent(new env.dom.Event('online'));
    expect(env.sync).toHaveBeenCalledOnce();

    // Stored 'wifi' renders as Manual without overwriting localStorage when connection.type is absent.
    const storedWifi = await mountSession({
      now: Date.now(), packs: [], online: true, connection: { effectiveType: '4g' }, storage: { 'av.packs.network': 'wifi' }
    });
    const storedSession = storedWifi.panelMod.createPackSession({
      root: storedWifi.root as unknown as HTMLElement, map: storedWifi.fakeMap as never, launch: () => null,
      launches: () => ({ saved: [], recent: [] }), opened: () => {}, progress: storedWifi.progress, hint: () => {}
    });
    storedSession.toggle();
    const storedSelect = storedWifi.host.querySelector('select')!;
    expect([...storedSelect.options].map(option => option.value)).toEqual(['manual', 'any']);
    expect(storedSelect.value).toBe('manual');
    expect(storedWifi.stored.get('av.packs.network')).toBe('wifi');
    storedWifi.fakeMap.emit('remove');

    // When connection.type is reported, all three options are shown and default is 'wifi'.
    for (const type of ['wifi', 'cellular']) {
      const detected = await mountSession({ now: Date.now(), packs: [], online: true, connection: { type } });
      const detectedSession = detected.panelMod.createPackSession({
        root: detected.root as unknown as HTMLElement, map: detected.fakeMap as never, launch: () => null,
        launches: () => ({ saved: [], recent: [] }), opened: () => {}, progress: detected.progress, hint: () => {}
      });
      detectedSession.toggle();
      const detectedSelect = detected.host.querySelector('select')!;
      expect([...detectedSelect.options].map(option => option.value)).toEqual(['manual', 'wifi', 'any']);
      expect(detectedSelect.value).toBe('wifi');
      detected.fakeMap.emit('remove');
    }
  });

  it('keeps Retry visible as the map turns and only remeasures the viewport on resize', async () => {
    const now = Date.now();
    const env = await mountSession({ now, packs: [makePack('alps', 'Alps', [6, 45, 7, 46], [], now)] });
    const width = vi.fn(() => 740), height = vi.fn(() => 360);
    Object.defineProperty(env.mapContainer, 'clientWidth', { get: width });
    Object.defineProperty(env.mapContainer, 'clientHeight', { get: height });
    env.panelMod.createPackSession({
      root: env.root as unknown as HTMLElement, map: env.fakeMap as never, launch: () => null,
      launches: () => ({ saved: [], recent: [] }), opened: () => {}, progress: env.progress, hint: () => {}
    });
    const retry = env.mapContainer.querySelector('button.packs-mark[data-status="stopped"]')!;
    const project = vi.spyOn(env.fakeMap, 'project');
    const a = { x: 400, y: 160 }, b = { x: 810, y: 420 };
    project.mockReturnValueOnce(a).mockReturnValueOnce(b);
    env.fakeMap.emit('move');
    const upright = retry.getAttribute('style');
    expect(upright).toBeTruthy();
    project.mockReturnValueOnce(b).mockReturnValueOnce(a);
    env.fakeMap.emit('move');
    expect(retry.hasAttribute('hidden')).toBe(false);
    expect(retry.getAttribute('style')).toBe(upright);
    expect(project).toHaveBeenCalledTimes(4);
    expect(width).toHaveBeenCalledOnce();
    width.mockReturnValue(360);
    height.mockReturnValue(740);
    project.mockReturnValueOnce(b).mockReturnValueOnce(a);
    env.fakeMap.emit('resize');
    expect(retry.hasAttribute('hidden')).toBe(true);

    const bearing = vi.spyOn(env.fakeMap, 'getBearing').mockReturnValue(-45);
    project.mockClear();
    // The west edge cuts the diamond between its centre and the eastern tip.
    project.mockImplementation(([lon, lat]) => ({
      x: -20 + 170 * (lon - 6.5 + lat - 45.5),
      y: 320 + 170 * (lon - 6.5 - (lat - 45.5))
    }));
    env.fakeMap.emit('move');
    expect(project.mock.calls).toEqual([[[6, 46]], [[7, 45]], [[7, 46]], [[6, 45]]]);
    expect(retry.hasAttribute('hidden')).toBe(false);
    expect(retry.getAttribute('style')).toContain('clamp(320px');

    // The horizontal diagonal passes behind the model. Its southern tip leaves room below.
    project.mockReturnValueOnce({ x: -20, y: -280 }).mockReturnValueOnce({ x: -20, y: 320 })
      .mockReturnValueOnce({ x: 280, y: 20 }).mockReturnValueOnce({ x: -320, y: 20 });
    env.fakeMap.emit('move');
    expect(retry.hasAttribute('hidden')).toBe(false);
    expect(retry.getAttribute('style')).toContain('clamp(20px, var(--topbar-clearance, 56px) + 96px, 276px)');
    bearing.mockReturnValue(45);
    project.mockReturnValueOnce({ x: -120, y: 20 }).mockReturnValueOnce({ x: 480, y: 20 })
      .mockReturnValueOnce({ x: 180, y: -280 }).mockReturnValueOnce({ x: 180, y: 320 });
    env.fakeMap.emit('move');
    expect(retry.hasAttribute('hidden')).toBe(false);
    expect(retry.getAttribute('style')).toContain('clamp(20px, var(--topbar-clearance, 56px) + 96px, 276px)');
    expect(project).toHaveBeenCalledTimes(12);
    expect(width).toHaveBeenCalledTimes(2);
    expect(height).toHaveBeenCalledTimes(2);
    env.fakeMap.emit('remove');
  });

  it('lets a failed Download reach the reporter, and still says Not downloaded', async () => {
    const broken = new DOMException('The database connection is closing.', 'InvalidStateError');
    // A plain function: a spy would handle the promise it returns.
    const env = await mountSession({ now: Date.parse('2026-12-03T12:00:00.000Z'), packs: [], online: true, add: async () => Promise.reject(broken) });
    const hint = vi.fn();
    const session = env.panelMod.createPackSession({
      root: env.root as unknown as HTMLElement, map: env.fakeMap as never, launch: () => null,
      launches: () => ({ saved: [], recent: [] }), opened: () => {}, progress: env.progress, hint
    });
    session.toggle();
    env.host.querySelector('.packs-frame')!.getBoundingClientRect = () => new env.dom.DOMRect(0, 0, 100, 100);
    env.fakeMap.emit('moveend');
    await vi.advanceTimersByTimeAsync(400);
    const download = env.host.querySelector('.packs-download') as unknown as HTMLButtonElement;
    expect(download.disabled).toBe(false);
    const seen: unknown[] = [], vitest = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection').on('unhandledRejection', reason => void seen.push(reason));
    try {
      download.click();
      await vi.waitFor(() => expect(seen).toEqual([broken]), { timeout: 1000 });
    } finally {
      process.removeAllListeners('unhandledRejection');
      for (const listener of vitest) process.on('unhandledRejection', listener);
    }
    expect(hint).toHaveBeenCalledWith('Not downloaded');
    env.fakeMap.emit('remove');
  });

  it('refreshes progress, marks, panel rows, and HELD/SCRIM GeoJSON via expiry timers on an offline metered device and clears timers on map remove', async () => {
    const t0 = Date.parse('2026-12-03T12:00:00.000Z');
    const throughMs = t0 + 10_000;
    const alps = makePack('alps', 'Alps', [6, 45, 7, 46], [{
      model: 'gfs',
      buildId: 'gfs-12z',
      cycle: '2026-12-03T12:00:00.000Z',
      throughMs,
      held: true, verified: true,
      heldAt: t0
    }], t0);

    const env = await mountSession({ now: t0, packs: [alps], online: false, connection: { type: 'cellular' }, model: 'gfs' });
    const session = env.panelMod.createPackSession({
      root: env.root as unknown as HTMLElement,
      map: env.fakeMap as never,
      launch: () => null,
      launches: () => ({ saved: [], recent: [] }),
      model: env.activeModel,
      opened: () => {},
      progress: env.progress,
      hint: () => {}
    });

    // Initially whole, live, cut out of offline scrim, and not past throughMs.
    expect(env.lastProgress.held).toBe(true);
    expect(env.lastProgress.stopped).toBe(false);
    expect(env.lastProgress.states.get('alps')?.status).toBe('whole');
    expect([...env.lastProgress.models]).toEqual(['gfs']);
    expect(contains(env.sources.get('av-packs-held')!.data, 6.5, 45.5)).toBe(true);
    expect(contains(env.sources.get('av-packs-scrim')!.data, 6.5, 45.5)).toBe(false);
    expect(env.paint.get('av-packs-scrim')?.['fill-opacity']).toBe(0.42);
    expect(env.mapContainer.querySelector('.packs-mark')?.getAttribute('data-status')).toBe('whole');
    expect(env.mapContainer.querySelector('.packs-mark')?.getAttribute('data-tone')).toBeNull();

    // Advance past throughMs: still live (keptUntil = throughMs + 1 h), but mark and row warn.
    vi.advanceTimersByTime(10_001);
    expect(env.lastProgress.held).toBe(true);
    expect(env.lastProgress.stopped).toBe(false);
    expect(env.lastProgress.states.get('alps')?.status).toBe('whole');
    expect(env.mapContainer.querySelector('.packs-mark')?.getAttribute('data-tone')).toBe('warn');

    session.toggle();
    expect(env.host.querySelector('.packs-state[data-status="whole"]')?.getAttribute('data-tone')).toBe('warn');
    session.toggle();

    // Advance past keptUntil(build): pack expires without any store mutation.
    vi.advanceTimersByTime(3_600_000);
    expect(env.lastProgress.held).toBe(false);
    expect(env.lastProgress.stopped).toBe(true);
    expect(env.lastProgress.states.get('alps')?.status).toBe('stopped');
    expect(env.lastProgress.models.size).toBe(0);
    expect(env.sources.get('av-packs-held')!.data.features).toEqual([]);
    expect(env.sources.get('av-packs-scrim')!.data.features).toEqual([]);
    expect(env.sources.get('av-packs-held')!.setData).toHaveBeenCalled();
    expect(env.sources.get('av-packs-scrim')!.setData).toHaveBeenCalled();
    expect(env.paint.get('av-packs-scrim')?.['fill-opacity']).toBe(0);
    expect(env.mapContainer.querySelector('button.packs-mark[data-status="stopped"]')).not.toBeNull();

    // Panel also reflects stopped state with retry affordance.
    session.toggle();
    expect(env.host.querySelector('.packs-menu > summary')?.getAttribute('data-tone')).toBe('warn');
    expect(env.host.querySelector('button[aria-label="Retry Alps"]')).not.toBeNull();
    session.toggle();

    // No network sync was attempted on the offline metered device.
    expect(env.sync).not.toHaveBeenCalled();

    // Map removal disposes packs cleanly.
    env.fakeMap.emit('remove');
    expect(env.dispose).toHaveBeenCalledTimes(1);
  });

  it('refreshes expiry state and SCRIM/HELD GeoJSON on visibilitychange resume (<= REFRESH_MS and > REFRESH_MS) without network sync on an offline metered device', async () => {
    for (const scenario of [
      // <= REFRESH_MS (20 min): pack starts past throughMs and expires 20 min after mount.
      { label: '<= REFRESH_MS', throughOffsetMs: -40 * 60_000, sleepMs: 20 * 60_000 },
      // > REFRESH_MS (75 min): pack expires 70 min after mount, app resumes 75 min after mount.
      { label: '> REFRESH_MS', throughOffsetMs: 10 * 60_000, sleepMs: 75 * 60_000 }
    ]) {
      const t0 = Date.parse('2026-12-03T12:00:00.000Z');
      const alps = makePack('alps', 'Alps', [6, 45, 7, 46], [{
        model: 'gfs',
        buildId: 'gfs-12z',
        cycle: '2026-12-03T12:00:00.000Z',
        throughMs: t0 + scenario.throughOffsetMs,
        held: true, verified: true,
        heldAt: t0 - 60 * 60_000
      }], t0 - 60 * 60_000);

      const env = await mountSession({ now: t0, packs: [alps], online: false, connection: { type: 'cellular' }, model: 'gfs' });
      const controller = new AbortController();
      env.wiringMod.createPackWiring({
        root: env.root as unknown as HTMLElement,
        map: env.fakeMap as never,
        launch: () => null,
        launches: () => ({ saved: [], recent: [] }),
        model: env.activeModel,
        hint: () => {},
        load: async () => env.panelMod,
        signal: controller.signal,
        whenReady: () => Promise.resolve()
      });

      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(env.wiringMod.packsHeld.value, scenario.label).toBe(true);
        expect(env.wiringMod.packsFailed.value, scenario.label).toBe(false);
        expect([...env.wiringMod.heldModels.value], scenario.label).toEqual(['gfs']);
        expect(env.wiringMod.packStates.value.get('alps')?.status, scenario.label).toBe('whole');
        expect(contains(env.sources.get('av-packs-held')!.data, 6.5, 45.5), scenario.label).toBe(true);
        expect(contains(env.sources.get('av-packs-scrim')!.data, 6.5, 45.5), scenario.label).toBe(false);

        // Simulate OS suspension: wall clock jumps past keptUntil without timers firing.
        vi.setSystemTime(t0 + scenario.sleepMs);
        Object.defineProperty(env.doc, 'visibilityState', { value: 'visible', configurable: true });
        env.doc.dispatchEvent(new env.dom.Event('visibilitychange'));

        expect(env.wiringMod.packsHeld.value, scenario.label).toBe(false);
        expect(env.wiringMod.packsFailed.value, scenario.label).toBe(true);
        expect(env.wiringMod.heldModels.value.size, scenario.label).toBe(0);
        expect(env.wiringMod.packStates.value.get('alps')?.status, scenario.label).toBe('stopped');
        expect(env.sources.get('av-packs-held')!.data.features, scenario.label).toEqual([]);
        expect(env.sources.get('av-packs-scrim')!.data.features, scenario.label).toEqual([]);
        expect(env.sources.get('av-packs-held')!.setData, scenario.label).toHaveBeenCalled();
        expect(env.sources.get('av-packs-scrim')!.setData, scenario.label).toHaveBeenCalled();
        expect(env.paint.get('av-packs-scrim')?.['fill-opacity'], scenario.label).toBe(0);
        expect(env.sync, scenario.label).not.toHaveBeenCalled();
      } finally {
        env.fakeMap.emit('remove');
        controller.abort();
      }
    }
  });

  it('handles mixed live and expired packs/models where one expires while another remains live', async () => {
    const t0 = Date.parse('2026-12-03T12:00:00.000Z');
    const alps = makePack('alps', 'Alps', [6, 45, 7, 46], [{
      model: 'icon-eu',
      buildId: 'icon-12z',
      cycle: '2026-12-03T12:00:00.000Z',
      throughMs: t0 + 10_000,
      held: true, verified: true,
      heldAt: t0
    }], t0);
    const pyrenees = makePack('pyrenees', 'Pyrenees', [0, 42, 1, 43], [{
      model: 'gfs',
      buildId: 'gfs-12z',
      cycle: '2026-12-03T12:00:00.000Z',
      throughMs: t0 + 4 * 3_600_000,
      held: true, verified: true,
      heldAt: t0
    }], t0);

    const env = await mountSession({ now: t0, packs: [alps, pyrenees], online: false, connection: { type: 'cellular' } });
    env.panelMod.createPackSession({
      root: env.root as unknown as HTMLElement,
      map: env.fakeMap as never,
      launch: () => null,
      launches: () => ({ saved: [], recent: [] }),
      opened: () => {},
      progress: env.progress,
      hint: () => {}
    });

    expect(env.lastProgress.held).toBe(true);
    expect(env.lastProgress.stopped).toBe(false);
    expect(new Set(env.lastProgress.models)).toEqual(new Set(['icon-eu', 'gfs']));
    expect(contains(env.sources.get('av-packs-held')!.data, 6.5, 45.5)).toBe(true);
    expect(contains(env.sources.get('av-packs-held')!.data, 0.5, 42.5)).toBe(true);
    expect(contains(env.sources.get('av-packs-scrim')!.data, 6.5, 45.5)).toBe(false);
    expect(contains(env.sources.get('av-packs-scrim')!.data, 0.5, 42.5)).toBe(false);

    // Advance past Alps keptUntil while Pyrenees remains live.
    vi.advanceTimersByTime(3_610_000);
    expect(env.lastProgress.held).toBe(false);
    expect(env.lastProgress.stopped).toBe(true);
    expect(env.lastProgress.states.get('alps')?.status).toBe('stopped');
    expect(env.lastProgress.states.get('pyrenees')?.status).toBe('whole');
    expect([...env.lastProgress.models]).toEqual(['gfs']);

    // HELD drops Alps and retains Pyrenees; SCRIM dims Alps while keeping Pyrenees cut out.
    expect(contains(env.sources.get('av-packs-held')!.data, 6.5, 45.5)).toBe(false);
    expect(contains(env.sources.get('av-packs-held')!.data, 0.5, 42.5)).toBe(true);
    expect(contains(env.sources.get('av-packs-scrim')!.data, 6.5, 45.5)).toBe(true);
    expect(contains(env.sources.get('av-packs-scrim')!.data, 0.5, 42.5)).toBe(false);
    expect(env.paint.get('av-packs-scrim')?.['fill-opacity']).toBe(0.42);
    expect(env.sync).not.toHaveBeenCalled();

    // A timer remains armed for Pyrenees's future expiry until map remove clears it.
    expect(vi.getTimerCount()).toBe(1);
    env.fakeMap.emit('remove');
    expect(vi.getTimerCount()).toBe(0);
    expect(env.dispose).toHaveBeenCalledTimes(1);
  });

  it('advances clock immediately in session.sync() so HELD/SCRIM and status update before a slow sync resolves', async () => {
    const t0 = Date.parse('2026-12-03T12:00:00.000Z');
    const alps = makePack('alps', 'Alps', [6, 45, 7, 46], [{
      model: 'gfs',
      buildId: 'gfs-12z',
      cycle: '2026-12-03T12:00:00.000Z',
      throughMs: t0 + 10 * 60_000,
      held: true, verified: true,
      heldAt: t0
    }], t0);

    const env = await mountSession({ now: t0, packs: [alps], online: true, connection: { type: 'wifi' }, model: 'gfs' });
    let finishSync!: () => void;
    env.sync.mockImplementation(() => new Promise<void>(resolve => { finishSync = resolve; }));

    const session = env.panelMod.createPackSession({
      root: env.root as unknown as HTMLElement,
      map: env.fakeMap as never,
      launch: () => null,
      launches: () => ({ saved: [], recent: [] }),
      model: env.activeModel,
      opened: () => {},
      progress: env.progress,
      hint: () => {}
    });

    expect(env.lastProgress.held).toBe(true);
    expect(contains(env.sources.get('av-packs-held')!.data, 6.5, 45.5)).toBe(true);
    expect(contains(env.sources.get('av-packs-scrim')!.data, 6.5, 45.5)).toBe(false);

    // Simulate OS suspension past keptUntil, then start a slow online sync (e.g. visibilitychange > REFRESH_MS).
    vi.setSystemTime(t0 + 75 * 60_000);
    const pendingSync = session.sync();

    // Even while packs.sync() is still pending, HELD/SCRIM and progress already reflect expiry.
    expect(env.sync).toHaveBeenCalledTimes(1);
    expect(env.lastProgress.held).toBe(false);
    expect(env.lastProgress.stopped).toBe(true);
    expect(env.lastProgress.models.size).toBe(0);
    expect(env.lastProgress.states.get('alps')?.status).toBe('stopped');
    expect(env.sources.get('av-packs-held')!.data.features).toEqual([]);
    expect(env.sources.get('av-packs-scrim')!.data.features).toEqual([]);
    expect(env.sources.get('av-packs-held')!.setData).toHaveBeenCalled();
    expect(env.sources.get('av-packs-scrim')!.setData).toHaveBeenCalled();

    finishSync();
    await pendingSync;
    env.fakeMap.emit('remove');
  });

  it('hoists servedBuilds out of pack list rendering, sorting, and progress effects', async () => {
    const t0 = Date.parse('2026-12-03T12:00:00.000Z');
    const packs = Array.from({ length: 12 }, (_, i) => makePack(`p-${i}`, `Area ${i}`, [i, 45, i + 1, 46], [{
      model: 'gfs',
      buildId: i < 10 ? 'gfs-00z' : 'gfs-12z',
      cycle: i < 10 ? '2026-12-03T00:00:00.000Z' : '2026-12-03T12:00:00.000Z',
      throughMs: t0 + 24 * 3_600_000,
      held: true, verified: true,
      heldAt: t0 - i * 1_000
    }], t0 - i * 1_000));
    const env = await mountSession({ now: t0, packs, online: true, model: 'gfs' });
    const storeMod = await import('@av/packs/store');
    const spy = vi.spyOn(storeMod, 'servedBuilds');
    try {
      const session = env.panelMod.createPackSession({
        root: env.root as unknown as HTMLElement,
        map: env.fakeMap as never,
        launch: () => null,
        launches: () => ({ saved: [], recent: [] }),
        model: env.activeModel,
        opened: () => {},
        progress: env.progress,
        hint: () => {}
      });
      // Initial mount observes stopProgress (1), stopMarks (1), and draw (1) — selectHeldBuilds calls servedBuilds intra-module: O(1), not O(N).
      expect(spy.mock.calls.length).toBeGreaterThan(0);
      expect(spy.mock.calls.length).toBeLessThanOrEqual(4);
      spy.mockClear();

      // Opening the panel sorts 12 packs (listed) and renders 12 rows including stopped fallback rows: O(1) servedBuilds calls (paint-only draw skips servedBuilds).
      session.toggle();
      expect(spy.mock.calls.length).toBeGreaterThan(0);
      expect(spy.mock.calls.length).toBeLessThanOrEqual(2);
      expect(env.host.querySelectorAll('.packs-list > li')).toHaveLength(12);
      env.fakeMap.emit('remove');
    } finally { spy.mockRestore(); }
  });
});
