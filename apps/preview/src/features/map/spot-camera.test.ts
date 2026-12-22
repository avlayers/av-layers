import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAP_MAX_ZOOM } from '../navigation/query-model';
import {
  endSpotCamera,
  moveToSpot,
  onSpotCameraSettle,
  spotCameraTarget
} from './spot-camera';

function createMockMap(initial = { lat: 45.8, lng: 6.2, zoom: 10, minZoom: 2 }) {
  let center = { lat: initial.lat, lng: initial.lng };
  let zoom = initial.zoom;
  const listeners = new Map<string, Set<(event?: unknown) => void>>();
  const emit = (type: string, event?: unknown) => {
    for (const cb of [...(listeners.get(type) ?? [])]) cb(event);
  };
  const map = {
    getCenter: () => center,
    getZoom: () => zoom,
    getMinZoom: () => initial.minZoom,
    on: (type: string, cb: (event?: unknown) => void) => {
      let set = listeners.get(type);
      if (!set) listeners.set(type, set = new Set());
      set.add(cb);
    },
    off: (type: string, cb: (event?: unknown) => void) => { listeners.get(type)?.delete(cb); },
    stop: vi.fn(() => { emit('moveend', { spotCamera: true }); }),
    jumpTo: vi.fn((opts: { center: [number, number]; zoom: number }, eventData?: unknown) => {
      emit('movestart', eventData);
      center = { lng: opts.center[0], lat: opts.center[1] };
      zoom = opts.zoom;
      emit('moveend', eventData);
    }),
    flyTo: vi.fn((_opts: { center: [number, number]; zoom: number; curve?: number; duration?: number }, eventData?: unknown) => {
      emit('movestart', eventData);
    }),
    easeTo: vi.fn((_opts: { center: [number, number]; zoom: number; duration?: number }, eventData?: unknown) => {
      emit('movestart', eventData);
    })
  };
  return {
    map,
    emit,
    settle(eventData: unknown = { spotCamera: true }, next?: { lat: number; lng: number; zoom: number }) {
      if (next) { center = { lat: next.lat, lng: next.lng }; zoom = next.zoom; }
      emit('moveend', eventData);
    }
  };
}

describe('moveToSpot', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('flies with curve 1.15, explicit bounded duration, lonNear wrap, and spotCamera tag within 150 km', () => {
    const h = createMockMap({ lat: -17.8, lng: 179.7, zoom: 9, minZoom: 2 });
    const started = moveToSpot(h.map, { lat: -17.8, lon: -179.9, zoom: 11 });

    expect(started).toBe(true);
    const call = h.map.flyTo.mock.calls[0]!;
    expect(call[0]).toMatchObject({ center: [180.1, -17.8], zoom: 11, curve: 1.15 });
    expect(call[0].duration).toBeGreaterThan(0);
    expect(call[0].duration).toBeLessThanOrEqual(650);
    expect(call[0]).not.toHaveProperty('maxDuration');
    expect(call[1]).toEqual({ spotCamera: true });
    expect(h.map.jumpTo).not.toHaveBeenCalled();
    expect(h.map.easeTo).not.toHaveBeenCalled();
    expect(call[0]).not.toHaveProperty('pitch');
    expect(call[0]).not.toHaveProperty('bearing');
    expect(spotCameraTarget(h.map)).toEqual({ center: { lat: -17.8, lng: -179.9 }, zoom: 11 });

    const settled = vi.fn();
    onSpotCameraSettle(h.map, settled);
    h.settle({ spotCamera: true }, { lat: -17.8, lng: 180.1, zoom: 11 });
    expect(spotCameraTarget(h.map)).toBeNull();
    expect(settled).toHaveBeenCalledOnce();
  });

  it('uses an explicit duration in (0, 650] ms without maxDuration across 5-150 km hops', () => {
    const hopsKm = [5, 20, 50, 100, 145];
    const durations: number[] = [];
    for (const km of hopsKm) {
      const h = createMockMap({ lat: 45.8, lng: 6.2, zoom: 10, minZoom: 2 });
      const dLat = km / 111.195;
      expect(moveToSpot(h.map, { lat: 45.8 + dLat, lon: 6.2, zoom: 11 })).toBe(true);
      const opts = h.map.flyTo.mock.calls[0]![0];
      expect(opts).not.toHaveProperty('maxDuration');
      expect(opts.duration).toBeGreaterThan(0);
      expect(opts.duration).toBeLessThanOrEqual(650);
      durations.push(opts.duration!);
    }
    // Longer hops scale monotonically up to the 650 ms ceiling.
    expect(durations[durations.length - 1]!).toBeGreaterThan(durations[0]!);
  });

  it('cuts to zoom - 0.5 then eases 260 ms to target zoom beyond 150 km with zero transit flyTo', () => {
    const h = createMockMap({ lat: 45.8, lng: 6.2, zoom: 10, minZoom: 2 });
    const stagingDuringJumpEnd: string[] = [];
    h.map.on('moveend', () => { stagingDuringJumpEnd.push(endSpotCamera(h.map, true)); });

    const started = moveToSpot(h.map, { lat: -45.03, lon: 168.66, zoom: 11 });

    expect(started).toBe(true);
    expect(h.map.flyTo).not.toHaveBeenCalled();
    expect(h.map.jumpTo).toHaveBeenCalledWith(
      { center: [168.66, -45.03], zoom: 10.5 },
      { spotCamera: true }
    );
    expect(h.map.easeTo).toHaveBeenCalledWith(
      { center: [168.66, -45.03], zoom: 11, duration: 260 },
      { spotCamera: true }
    );
    expect(stagingDuringJumpEnd).toEqual(['staging']);
    // Pending destination stays active after the synchronous jumpTo moveend until easeTo finishes.
    expect(spotCameraTarget(h.map)).toEqual({ center: { lat: -45.03, lng: 168.66 }, zoom: 11 });

    h.settle({ spotCamera: true }, { lat: -45.03, lng: 168.66, zoom: 11 });
    expect(stagingDuringJumpEnd).toEqual(['staging', 'settled']);
    expect(spotCameraTarget(h.map)).toBeNull();
  });

  it('clamps the long-range jumpTo staging zoom to map.getMinZoom()', () => {
    const h = createMockMap({ lat: 45.8, lng: 6.2, zoom: 2, minZoom: 2 });
    moveToSpot(h.map, { lat: -45.03, lon: 168.66, zoom: 2.2 });
    expect(h.map.jumpTo).toHaveBeenCalledWith(
      { center: [168.66, -45.03], zoom: 2 },
      { spotCamera: true }
    );
  });

  it('clamps destination zoom to map.getMaxZoom() (defaulting to MAP_MAX_ZOOM) so arrival settles cleanly', () => {
    const h = createMockMap({ lat: 45.8, lng: 6.2, zoom: 10, minZoom: 2 });
    const settled = vi.fn();
    moveToSpot(h.map, { lat: 45.9, lon: 6.3, zoom: 22 });
    onSpotCameraSettle(h.map, settled);
    expect(h.map.flyTo.mock.calls[0]![0]).toMatchObject({ zoom: MAP_MAX_ZOOM });
    expect(spotCameraTarget(h.map)).toEqual({ center: { lat: 45.9, lng: 6.3 }, zoom: MAP_MAX_ZOOM });
    h.settle({ spotCamera: true }, { lat: 45.9, lng: 6.3, zoom: MAP_MAX_ZOOM });
    expect(settled).toHaveBeenCalledOnce();
  });

  it('cuts in 0 ms via jumpTo under prefers-reduced-motion: reduce', () => {
    vi.stubGlobal('window', { matchMedia: (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }) });
    const h = createMockMap({ lat: 45.8, lng: 6.2, zoom: 10, minZoom: 2 });

    const started = moveToSpot(h.map, { lat: 46.2, lon: 6.8, zoom: 11 });

    expect(started).toBe(false);
    expect(h.map.jumpTo).toHaveBeenCalledWith({ center: [6.8, 46.2], zoom: 11 });
    expect(h.map.flyTo).not.toHaveBeenCalled();
    expect(h.map.easeTo).not.toHaveBeenCalled();
    expect(spotCameraTarget(h.map)).toBeNull();
  });

  it('cuts via jumpTo when already within 50 m and 0.05 zoom', () => {
    const h = createMockMap({ lat: 45.8, lng: 6.2, zoom: 11, minZoom: 2 });
    const started = moveToSpot(h.map, { lat: 45.8001, lon: 6.2001, zoom: 11.02 });

    expect(started).toBe(false);
    expect(h.map.jumpTo).toHaveBeenCalledWith({ center: [6.2001, 45.8001], zoom: 11.02 });
    expect(h.map.flyTo).not.toHaveBeenCalled();
    expect(h.map.easeTo).not.toHaveBeenCalled();
  });

  it('clears the pending destination and drops settle callbacks on an untagged user movestart', () => {
    const h = createMockMap({ lat: 45.8, lng: 6.2, zoom: 10, minZoom: 2 });
    moveToSpot(h.map, { lat: 46.0, lon: 6.5, zoom: 11 });
    const settled = vi.fn();
    onSpotCameraSettle(h.map, settled);

    h.emit('movestart', {});
    expect(spotCameraTarget(h.map)).toBeNull();
    expect(endSpotCamera(h.map, true)).toBe('cancelled');
    expect(endSpotCamera(h.map, false)).toBe('cancelled');
    expect(settled).not.toHaveBeenCalled();
  });

  it('treats a mid-flight moveend({ spotCamera: true }) as cancelled and drops settle callbacks', () => {
    const h = createMockMap({ lat: 45.8, lng: 6.2, zoom: 10, minZoom: 2 });
    const outcomes: string[] = [];
    h.map.on('moveend', () => { outcomes.push(endSpotCamera(h.map, true)); });
    moveToSpot(h.map, { lat: 46.2, lon: 6.8, zoom: 11 });
    const settled = vi.fn();
    onSpotCameraSettle(h.map, settled);

    // MapLibre _camera.stop(true) fires moveend({ spotCamera: true }) while still mid-flight.
    h.settle({ spotCamera: true }, { lat: 46.0, lng: 6.5, zoom: 10.4 });
    expect(outcomes).toEqual(['cancelled']);
    expect(spotCameraTarget(h.map)).toBeNull();
    expect(settled).not.toHaveBeenCalled();
  });
});
