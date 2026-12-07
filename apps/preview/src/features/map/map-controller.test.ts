import { describe, expect, it, vi } from 'vitest';
import { mapClockTimeZone } from '@av/client/timezone';
import { createMap, createMapCamera, maplibregl } from './map-controller';

vi.mock('maplibre-gl', () => ({
  setWorkerUrl: vi.fn(),
  AttributionControl: class { _updateCompactMinimize = vi.fn(); constructor(readonly options: object) {} },
  Map: vi.fn(function () {
    const once = new Map<string, Set<() => void>>(), controls: unknown[] = [];
    return {
      controls, addControl(control: unknown) { controls.push(control); },
      once(type: string, listener: () => void) { (once.get(type) ?? once.set(type, new Set()).get(type)!).add(listener); },
      off(type: string, listener: () => void) { once.get(type)?.delete(listener); },
      fire(type: string) { const listeners = [...once.get(type) ?? []]; once.delete(type); for (const listener of listeners) listener(); }
    };
  })
}));

describe('map credits', () => {
  const credits = () => {
    const map = createMap({ container: {} as HTMLElement, offlineFixture: true, camera: null }) as unknown as { controls: Array<{ options: object; _updateCompactMinimize: ReturnType<typeof vi.fn> }>; fire(type: string): void };
    return { map, control: map.controls[0]! };
  };
  it('opens as the compact control and closes 5 s after the map loads', () => {
    vi.useFakeTimers();
    const { map, control } = credits();
    expect(control.options).toMatchObject({ compact: true });
    vi.advanceTimersByTime(10_000);
    expect(control._updateCompactMinimize).not.toHaveBeenCalled();
    map.fire('load');
    vi.advanceTimersByTime(4_999);
    expect(control._updateCompactMinimize).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(control._updateCompactMinimize).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
  it('closes at the first touch of the map, once', () => {
    vi.useFakeTimers();
    const { map, control } = credits();
    map.fire('load');
    map.fire('touchstart');
    map.fire('wheel');
    vi.advanceTimersByTime(10_000);
    expect(control._updateCompactMinimize).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

it('uses the bounded per-source tile cache on every memory class', () => {
  createMap({ container: {} as HTMLElement, offlineFixture: true, camera: null });
  expect(maplibregl.Map).toHaveBeenCalledWith(expect.objectContaining({ maxTileCacheSize: 24, maxTileCacheZoomLevels: 2 }));
});

it('caps the drawing buffer at 2x and leaves lower densities on devicePixelRatio', () => {
  const pixelRatio = (dpr: number) => {
    vi.stubGlobal('devicePixelRatio', dpr);
    createMap({ container: {} as HTMLElement, offlineFixture: true, camera: null });
    return (vi.mocked(maplibregl.Map).mock.lastCall![0] as { pixelRatio?: number }).pixelRatio;
  };
  expect([pixelRatio(3), pixelRatio(2)]).toEqual([2, undefined]);
  vi.unstubAllGlobals();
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
