import { describe, expect, it, vi } from 'vitest';
import { mapClockTimeZone } from '@av/client/timezone';
import { MAP_MAX_ZOOM } from '../navigation/query-model';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { closeCredits, createMap, createMapCamera, maplibregl, setModelCredit } from './map-controller';

vi.mock('maplibre-gl', () => ({
  setWorkerUrl: vi.fn(),
  AttributionControl: class {
    // Compact once the style has brought an attribution.
    _container = { classList: Object.assign(new Set<string>(), { contains(this: Set<string>, name: string) { return this.has(name); } }) };
    _updateCompactMinimize = vi.fn();
    _updateAttributions = vi.fn();
    _compactButton = { clicks: [] as (() => void)[], addEventListener(_type: string, listener: () => void) { this.clicks.push(listener); } };
    constructor(public options: object) {}
  },
  Map: vi.fn(function () {
    const once = new Map<string, Set<() => void>>(), on = new Map<string, Set<() => void>>(), controls: unknown[] = [];
    return {
      controls, addControl(control: unknown) { controls.push(control); },
      once(type: string, listener: () => void) { (once.get(type) ?? once.set(type, new Set()).get(type)!).add(listener); },
      on(type: string, listener: () => void) { (on.get(type) ?? on.set(type, new Set()).get(type)!).add(listener); },
      off(type: string, listener: () => void) { once.get(type)?.delete(listener); on.get(type)?.delete(listener); },
      fire(type: string) { const listeners = [...once.get(type) ?? [], ...on.get(type) ?? []]; once.delete(type); for (const listener of listeners) listener(); }
    };
  })
}));

describe('map credits', () => {
  type Control = { options: object; _container: { classList: Set<string> }; _updateCompactMinimize: ReturnType<typeof vi.fn>; _updateAttributions: ReturnType<typeof vi.fn>;
    _compactButton: { clicks: (() => void)[] } };
  /** A press on ⓘ: MapLibre toggles the shown class first, then the app's listener runs. */
  const press = (control: Control) => {
    const { classList } = control._container;
    if (!classList.has('maplibregl-compact')) return;
    if (classList.has('maplibregl-compact-show')) classList.delete('maplibregl-compact-show'); else classList.add('maplibregl-compact-show');
    for (const listener of control._compactButton.clicks) listener();
  };
  const credits = (compact = true) => {
    const map = createMap({ container: {} as HTMLElement, offlineFixture: true, camera: null }) as unknown as { controls: Control[]; fire(type: string): void };
    const control = map.controls[0]!;
    if (compact) control._container.classList.add('maplibregl-compact');
    return { map, control };
  };
  it('opens as the compact control and closes 5 s after the map is made, without waiting for its tiles', () => {
    vi.useFakeTimers();
    const { control } = credits();
    expect(control.options).toMatchObject({ compact: true });
    vi.advanceTimersByTime(4_999);
    expect(control._updateCompactMinimize).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(control._updateCompactMinimize).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
  it('closes at the first touch of the map, once', () => {
    vi.useFakeTimers();
    const { map, control } = credits();
    map.fire('touchstart');
    map.fire('wheel');
    map.fire('styledata');
    vi.advanceTimersByTime(10_000);
    expect(control._updateCompactMinimize).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
  it('stays as the pilot leaves it once ⓘ is pressed in the first 5 s', () => {
    vi.useFakeTimers();
    const { map, control } = credits();
    control._container.classList.add('maplibregl-compact-show');
    press(control);
    press(control);
    map.fire('touchstart');
    vi.advanceTimersByTime(10_000);
    expect(control._updateCompactMinimize).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
  it('closes reopened credits when a card or the route opens', () => {
    vi.useFakeTimers();
    const { map, control } = credits();
    vi.advanceTimersByTime(5_000);
    press(control);
    closeCredits(map as never);
    expect(control._updateCompactMinimize).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
  it('credits the shown model\'s data and its licence', () => {
    const { map, control } = credits();
    setModelCredit(map as never, 'icon-eu');
    expect(JSON.stringify(control.options)).toContain('DWD');
    expect(JSON.stringify(control.options)).toContain('CC BY 4.0');
    setModelCredit(map as never, 'hrdps');
    expect(JSON.stringify(control.options)).toContain('ECCC');
    expect(JSON.stringify(control.options)).toContain('Data Servers End-use Licence');
    expect(JSON.stringify(control.options)).toContain('https://eccc-msc.github.io/open-data/en/licence/');
    setModelCredit(map as never, null);
    expect(JSON.stringify(control.options)).not.toContain('DWD');
    expect(JSON.stringify(control.options)).not.toContain('ECCC');
    expect(control._updateAttributions).toHaveBeenCalledTimes(3);
    setModelCredit(map as never, 'icon-ch1');
    expect(JSON.stringify(control.options)).toContain('Source: MeteoSwiss');
    // Every configured model's licence names its data source.
    setModelCredit(map as never, null);
    const bare = JSON.stringify(control.options);
    for (const { modelId } of MODEL_OPTIONS) {
      setModelCredit(map as never, modelId);
      expect(JSON.stringify(control.options), modelId).not.toBe(bare);
    }
  });
  it('closes when a point card or the route opens', () => {
    vi.useFakeTimers();
    const { map, control } = credits();
    closeCredits(map as never);
    closeCredits(map as never);
    vi.advanceTimersByTime(10_000);
    expect(control._updateCompactMinimize).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
  it('closes them once the style brings the attribution, when asked before', () => {
    const { map, control } = credits(false);
    closeCredits(map as never);
    control._container.classList.add('maplibregl-compact');
    map.fire('styledata');
    map.fire('styledata');
    expect(control._updateCompactMinimize).toHaveBeenCalledTimes(2);
  });
});

describe('terrain at rest', () => {
  function terrain() {
    const map = createMap({ container: {} as HTMLElement, offlineFixture: false, camera: null });
    const connection = { saveData: false, effectiveType: '4g' };
    vi.stubGlobal('navigator', { onLine: true, connection });
    const load = () => {
      const source = { maxzoom: 15 }, child = { dem: true };
      const tiles = { getSource: () => source, getIds: () => ['a', 'b'], getTileByID: (id: string) => id === 'a' ? { dem: true } : child };
      Object.assign(map, { getSource: tiles.getSource, style: { tileManagers: { 'terrain-dem': tiles } } });
      map.fire('style.load');
      return { source, child };
    };
    const idle = (zoom = MAP_MAX_ZOOM) => {
      Object.assign(map, { getZoom: () => zoom });
      map.fire('idle');
      return map.getSource('terrain-dem')!.maxzoom;
    };
    Object.assign(map, { _update: vi.fn() });
    return { map, load, idle, connection };
  }

  it('refines by one decoded level, capped at z18 even at MAP_MAX_ZOOM, and stays at z15 in motion or on weak links', () => {
    const { map, load, idle, connection } = terrain();
    try {
      const { source } = load();
      expect([idle(15.49), idle(15.5), idle(15.5)]).toEqual([15, 16, 16]);
      map.fire('movestart');
      expect([idle(), idle(), idle(), idle()]).toEqual([16, 17, 18, 18]);
      map.fire('movestart');
      expect(source.maxzoom).toBe(15);
      connection.saveData = true;
      expect(idle()).toBe(15);
      connection.saveData = false;
      connection.effectiveType = '2g';
      expect(idle()).toBe(15);
      connection.effectiveType = '4g';
      vi.stubGlobal('navigator', { onLine: false });
      expect(idle()).toBe(15);
      expect(map._update).toHaveBeenCalledTimes(4);
    } finally {
      map.fire('remove');
      vi.unstubAllGlobals();
    }
  });

  it.each([16, 18])('restores the parent on an empty z%i without retrying until movement or a new style', zoom => {
    const { map, load, idle } = terrain();
    try {
      const { source, child } = load();
      child.dem = false;
      expect(idle()).toBe(15);
      child.dem = true;
      for (let level = 16; level <= zoom; level++) expect(idle()).toBe(level);
      child.dem = false;
      expect(idle()).toBe(zoom - 1);
      child.dem = true;
      expect(idle()).toBe(zoom - 1);
      const replacement = load();
      expect(idle()).toBe(16);
      expect(source.maxzoom).toBe(zoom - 1);
      replacement.child.dem = false;
      expect(idle()).toBe(15);
      map.fire('movestart');
      replacement.child.dem = true;
      expect(idle()).toBe(16);
    } finally {
      map.fire('remove');
      vi.unstubAllGlobals();
    }
  });
});

it('uses MAP_MAX_ZOOM and the bounded per-source tile cache on every memory class', () => {
  createMap({ container: {} as HTMLElement, offlineFixture: true, camera: null });
  expect(maplibregl.Map).toHaveBeenCalledWith(expect.objectContaining({ maxZoom: MAP_MAX_ZOOM, maxTileCacheSize: 24, maxTileCacheZoomLevels: 2 }));
});

it('caps the drawing buffer at 2x and leaves lower densities on devicePixelRatio', () => {
  const pixelRatio = (dpr: number) => {
    vi.stubGlobal('devicePixelRatio', dpr);
    createMap({ container: {} as HTMLElement, offlineFixture: true, camera: null });
    return (vi.mocked(maplibregl.Map).mock.lastCall![0] as { pixelRatio?: number }).pixelRatio;
  };
  expect([pixelRatio(3), pixelRatio(2)]).toEqual([2, undefined]);
});

function camera(lng: number, lat = 40) {
  const map = {
    getCenter: () => ({ lat, lng }), getZoom: () => 5, fitBounds: vi.fn()
  };
  return { map, camera: createMapCamera(map as never, { home: { lat: 40, lng: 0 }, followsPlace: false, browserTimeZone: 'America/Denver', loadZoneLookup: async () => mapClockTimeZone }) };
}

describe('map camera', () => {
  it('keeps the browser zone until the map leaves home', async () => {
    const test = camera(0);
    await test.camera.zoneReady;
    expect(test.camera.sync().changed).toBe(false);
    expect(test.camera.timeZone()).toBe('America/Denver');
    expect(test.camera.followsPlace()).toBe(false);
  });

  it('switches to the civil zone of the map centre after meaningful movement', async () => {
    const test = camera(44.5);
    await test.camera.zoneReady;
    expect(test.camera.sync().changed).toBe(true);
    expect(test.camera.followsPlace()).toBe(true);
    expect(test.camera.timeZone()).toBe('Asia/Yerevan');
  });

  it('uses the nautical longitude zone offshore', async () => {
    const test = camera(-45, 30);
    await test.camera.zoneReady;
    test.camera.sync();
    expect(test.camera.timeZone()).toBe('Etc/GMT+3');
  });

  it('computes a metric or imperial scale', () => {
    const test = camera(0);
    expect(test.camera.scale('metric').text).toMatch(/km$/);
    expect(test.camera.scale('imperial').text).toMatch(/mi$/);
  });
});

it('resolves a settled move across a nearby timezone border and a selected launch exactly', async () => {
  let center = { lat: 46, lng: 7 };
  const lookup = vi.fn((_lat: number, lon: number) => lon < 7.01 ? 'Europe/Zurich' : 'Europe/Athens');
  const clock = createMapCamera({ getCenter: () => center } as never, { home: center, followsPlace: true, browserTimeZone: 'UTC', loadZoneLookup: async () => lookup });
  await clock.zoneReady;
  clock.sync(true);
  center = { lat: 46, lng: 7.02 };
  clock.sync(false);
  expect(clock.timeZone()).toBe('Europe/Zurich');
  clock.sync(true);
  expect(clock.timeZone()).toBe('Europe/Athens');
  clock.sync(true, { lat: 46, lon: 7.005 });
  expect(clock.timeZone()).toBe('Europe/Zurich');
  expect(lookup).toHaveBeenLastCalledWith(46, 7.005);
});

it('resets the clock to UTC and reports fallback when timezone loading or a place lookup fails', async () => {
  const map = { getCenter: () => ({ lat: 40, lng: 44.5 }) };
  for (const loadZoneLookup of [async () => { throw new Error('offline'); }, async () => () => { throw new Error('zone'); }]) {
    const clock = createMapCamera(map as never, { home: { lat: 40, lng: 0 }, followsPlace: true, browserTimeZone: 'America/Denver', loadZoneLookup });
    await clock.zoneReady;
    expect(() => clock.sync(true)).not.toThrow();
    expect(clock.timeZone()).toBe('UTC');
    expect(clock.zoneFallback()).toBe(true);
    expect(clock.zoneAt(46.41, 8.13)).toEqual({ timeZone: 'UTC', fallback: true });
  }
});

it('resolves a coordinate zone via zoneAt without shifting on map pan', async () => {
  const test = camera(44.5);
  await test.camera.zoneReady;
  expect(test.camera.zoneAt(46.41, 8.13)).toEqual({ timeZone: 'Europe/Zurich', fallback: false });
  expect(test.camera.zoneFallback()).toBe(false);
});

it('uses UTC for an invalid timezone lookup coordinate', () => {
  expect(mapClockTimeZone(91, 45)).toBe('UTC');
});
