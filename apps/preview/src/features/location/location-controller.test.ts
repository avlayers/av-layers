import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Map } from 'maplibre-gl';
import { createLocationController } from './location-controller';

type Locate = (success: PositionCallback, error: PositionErrorCallback, options?: PositionOptions) => void;
const at = (longitude: number, latitude: number) => ({ coords: { longitude, latitude } }) as GeolocationPosition;
const failure = (code: number, message: string) => ({ code, message }) as GeolocationPositionError;

function geolocate(getCurrentPosition: Locate) {
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });
}

function createHarness(initialNow = 1_000_000) {
  let nowMs = initialNow;
  let zoom = 6;
  let center = { lng: 0, lat: 20 };
  const moveHandlers = new Set<() => void>();
  const map = {
    getZoom: () => zoom,
    getCenter: () => center,
    jumpTo: vi.fn(({ center: nextCenter, zoom: nextZoom }: { center: [number, number]; zoom: number }) => {
      center = { lng: nextCenter[0], lat: nextCenter[1] };
      zoom = nextZoom;
    }),
    project: ([lng, lat]: [number, number]) => ({ x: lng * 2, y: lat * 2 }),
    on: (_event: string, fn: () => void) => { moveHandlers.add(fn); },
    off: (_event: string, fn: () => void) => { moveHandlers.delete(fn); },
    getContainer: () => ({ append: () => {} })
  } as unknown as Map;
  vi.stubGlobal('document', { createElement: () => ({ style: {}, setAttribute() {}, remove: vi.fn() }) });
  const messages: string[] = [], busyStates: boolean[] = [];
  const controller = createLocationController({
    map,
    publish: { message: msg => messages.push(msg), detail: () => {}, busy: b => busyStates.push(b) },
    isAborted: () => false,
    isMapFailed: () => false,
    now: () => nowMs
  });
  return {
    controller, map, messages, busyStates,
    setNow(next: number) { nowMs = next; },
    setCenter(lng: number, lat: number) { center = { lng, lat }; }
  };
}

describe('location controller', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('requests a fast coarse fix first and jumps the map to at least zoom 10', () => {
    const h = createHarness(), calls: PositionOptions[] = [];
    geolocate((success, _error, options) => { calls.push(options ?? {}); success(at(-78.5, 38.7)); });
    h.controller.locate();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ enableHighAccuracy: false, timeout: 3_000 });
    expect(h.map.jumpTo).toHaveBeenCalledWith({ center: [-78.5, 38.7], zoom: 10 });
    expect(h.busyStates).toEqual([true, false]);
    expect(h.messages.at(-1)).toBe('');
  });

  it('retries across position-unavailable and timeout errors but stops immediately on permission denied', () => {
    const h = createHarness(), calls: PositionOptions[] = [];
    geolocate((success, error, options) => {
      calls.push(options ?? {});
      if (calls.length === 1) error(failure(3, 'Timed out'));
      else if (calls.length === 2) error(failure(2, 'Unavailable'));
      else success(at(-105.27, 40.015));
    });
    h.controller.locate();
    expect(calls).toHaveLength(3);
    expect(calls.map(c => c.enableHighAccuracy)).toEqual([false, true, false]);
    expect(h.map.jumpTo).toHaveBeenCalledWith({ center: [-105.27, 40.015], zoom: 10 });

    // Permission denied stops immediately without retrying.
    calls.length = 0;
    h.controller.reset();
    geolocate((_success, error, options) => { calls.push(options ?? {}); error(failure(1, 'Denied')); });
    h.controller.locate();
    expect(calls).toHaveLength(1);
    expect(h.messages.at(-1)).toBe('Location permission denied');
  });

  it('uses a warm cached fix immediately and does not hijack the camera if the user pans before background refresh completes', () => {
    const h = createHarness();
    let calls = 0;
    let pendingSuccess: PositionCallback = () => {};
    geolocate(success => { if (++calls === 1) success(at(-78.5, 38.7)); else pendingSuccess = success; });

    // Cold click populates the cache.
    h.controller.locate();
    expect(h.map.jumpTo).toHaveBeenCalledTimes(1);

    // Warm click within TTL jumps immediately without setting busy(true).
    h.setNow(1_010_000);
    h.busyStates.length = 0;
    h.controller.locate();
    expect(h.busyStates).toEqual([false]);
    expect(h.map.jumpTo).toHaveBeenCalledTimes(2);

    // User pans away while background refresh is in flight; resolving refresh updates cache without hijacking camera.
    h.setCenter(-79.0, 39.0);
    pendingSuccess(at(-78.52, 38.72));
    expect(h.map.jumpTo).toHaveBeenCalledTimes(2);
  });
});
