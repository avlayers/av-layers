import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Map } from 'maplibre-gl';
import { createLocationController } from './location-controller';

interface Call { success: PositionCallback; error: PositionErrorCallback; options: PositionOptions }
const fix = (longitude: number, latitude: number, accuracy = 50, timestamp = 1_000_000) => ({ coords: { longitude, latitude, accuracy }, timestamp }) as GeolocationPosition;
const failure = (code: number, message: string) => ({ code, message }) as GeolocationPositionError;

/** A 400×800 map where one degree is 100 px, so the refine distance (15% of 400 px) is 0.6°. */
function createHarness() {
  let nowMs = 1_000_000, zoom = 6, center = { lng: 0, lat: 20 };
  const calls: Call[] = [];
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition: (success: PositionCallback, error: PositionErrorCallback, options: PositionOptions) => calls.push({ success, error, options }) } });
  vi.stubGlobal('document', { createElement: () => ({ style: {}, setAttribute() {}, remove: vi.fn() }) });
  const pulses: number[] = [];
  const map = {
    getZoom: () => zoom,
    getCenter: () => center,
    jumpTo: vi.fn(({ center: next, zoom: nextZoom }: { center: [number, number]; zoom: number }) => { center = { lng: next[0], lat: next[1] }; zoom = nextZoom; }),
    project: ([lng, lat]: [number, number]) => ({ x: lng * 100, y: lat * 100 }),
    on: () => {}, off: () => {},
    getContainer: () => ({ clientWidth: 400, clientHeight: 800, append: () => pulses.push(nowMs) })
  } as unknown as Map;
  const messages: string[] = [], busy: boolean[] = [];
  const controller = createLocationController({
    map, publish: { message: msg => messages.push(msg), detail: () => {}, busy: b => busy.push(b) },
    isAborted: () => false, isMapFailed: () => false, now: () => nowMs
  });
  const byAccuracy = (precise: boolean) => calls.filter(call => call.options.enableHighAccuracy === precise).at(-1)!;
  return {
    controller, map, messages, busy, calls, pulses,
    coarse: () => byAccuracy(false), precise: () => byAccuracy(true),
    advance(ms: number) { nowMs += ms; vi.advanceTimersByTime(ms); },
    pan(lng: number, lat: number) { center = { lng, lat }; }
  };
}

describe('location controller', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('asks for a coarse and a precise fix at once; an on-screen coarse fix jumps to zoom 10', () => {
    const h = createHarness();
    h.controller.locate();
    expect(h.calls.map(call => call.options)).toEqual([
      expect.objectContaining({ enableHighAccuracy: false, maximumAge: 120_000 }),
      expect.objectContaining({ enableHighAccuracy: true, maximumAge: 0 })
    ]);
    expect(h.messages.at(-1)).toBe('Locating…');
    h.coarse().success(fix(6.2, 45.9, 2_000));
    expect(h.map.jumpTo).toHaveBeenCalledWith({ center: [6.2, 45.9], zoom: 10 });
    expect(h.busy).toEqual([true, false]);
    expect(h.messages.at(-1)).toBe('');
  });

  it('holds a wide coarse fix until the precise one, or until 3 s after the tap', () => {
    const h = createHarness();
    h.controller.locate();
    h.coarse().success(fix(6, 45, 40_000));
    expect(h.map.jumpTo).not.toHaveBeenCalled();
    h.advance(3_000);
    expect(h.map.jumpTo).toHaveBeenCalledWith({ center: [6, 45], zoom: 10 });

    const late = createHarness();
    late.controller.locate();
    late.advance(4_000);
    late.coarse().success(fix(7, 46, 40_000));
    expect(late.map.jumpTo).toHaveBeenCalledWith({ center: [7, 46], zoom: 10 });

    const failed = createHarness();
    failed.controller.locate();
    failed.coarse().success(fix(8, 47, 40_000));
    failed.precise().error(failure(2, 'Unavailable'));
    expect(failed.map.jumpTo).toHaveBeenCalledWith({ center: [8, 47], zoom: 10 });
  });

  it('a precise fix moves the camera again only past the refine distance, and only while the camera stayed', () => {
    const h = createHarness();
    h.controller.locate();
    h.coarse().success(fix(6, 45, 2_000));
    h.precise().success(fix(6.3, 45));
    expect(h.map.jumpTo).toHaveBeenCalledTimes(1);
    expect(h.pulses).toHaveLength(2);

    const far = createHarness();
    far.controller.locate();
    far.coarse().success(fix(6, 45, 2_000));
    far.precise().success(fix(7, 45));
    expect(far.map.jumpTo).toHaveBeenLastCalledWith({ center: [7, 45], zoom: 10 });

    const panned = createHarness();
    panned.controller.locate();
    panned.coarse().success(fix(6, 45, 2_000));
    panned.pan(5, 44);
    panned.precise().success(fix(7, 45));
    expect(panned.map.jumpTo).toHaveBeenCalledTimes(1);
  });

  it('ignores a coarse fix after the precise one and keeps the precise fix for the next tap', () => {
    const h = createHarness();
    h.controller.locate();
    h.precise().success(fix(6, 45));
    h.coarse().success(fix(9, 49, 1_000));
    expect(h.map.jumpTo).toHaveBeenCalledTimes(1);
    h.pan(0, 0);
    h.advance(10_000);
    h.controller.locate();
    expect(h.map.jumpTo).toHaveBeenLastCalledWith({ center: [6, 45], zoom: 10 });
    expect(h.calls).toHaveLength(3);
    expect(h.calls[2]!.options.enableHighAccuracy).toBe(true);
  });

  it('a tap while the precise request runs reuses it; a tap with nothing to show does nothing', () => {
    const h = createHarness();
    h.controller.locate();
    h.controller.locate();
    expect(h.calls).toHaveLength(2);
    expect(h.map.jumpTo).not.toHaveBeenCalled();
    h.coarse().success(fix(6, 45, 2_000));
    h.pan(0, 0);
    h.advance(200_000);
    h.controller.locate();
    expect(h.calls).toHaveLength(2);
    expect(h.map.jumpTo).toHaveBeenLastCalledWith({ center: [6, 45], zoom: 10 });
  });

  it('stops on permission denied and reports other errors once both requests fail', () => {
    const h = createHarness();
    h.controller.locate();
    h.coarse().error(failure(1, 'Denied'));
    expect(h.messages.at(-1)).toBe('Location permission denied');
    expect(h.busy.at(-1)).toBe(false);
    h.precise().success(fix(6, 45));
    expect(h.map.jumpTo).not.toHaveBeenCalled();

    const both = createHarness();
    both.controller.locate();
    both.coarse().error(failure(3, 'Timed out'));
    expect(both.messages.at(-1)).toBe('Locating…');
    both.precise().error(failure(2, 'Unavailable'));
    expect(both.messages.at(-1)).toBe('Location unavailable');
    both.controller.locate();
    expect(both.calls).toHaveLength(4);
  });

  it('reset drops the held fix, its timer and the cached fix', () => {
    const h = createHarness();
    h.controller.locate();
    h.coarse().success(fix(6, 45, 40_000));
    h.controller.reset();
    h.advance(3_000);
    expect(h.map.jumpTo).not.toHaveBeenCalled();
    h.controller.locate();
    expect(h.calls).toHaveLength(4);
  });
});
