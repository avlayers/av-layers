import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Map } from 'maplibre-gl';
import { createFixStore, MAX_FIX_AGE_MS } from './last-fix';
import { createLocationController } from './location-controller';

interface Call { success: PositionCallback; error: PositionErrorCallback; options: PositionOptions }
const fix = (longitude: number, latitude: number, accuracy = 50, timestamp = 1_000_000) => ({ coords: { longitude, latitude, accuracy }, timestamp }) as GeolocationPosition;
const failure = (code: number, message: string) => ({ code, message }) as GeolocationPositionError;

/** A 400×800 map where one degree is 100 px, so the refine distance (15% of 400 px) is 0.6°. */
function createHarness(storage = memoryStorage(), permission: PermissionState | null = null, onClear?: () => void, onJump?: (at: { lat: number; lon: number }) => void) {
  let nowMs = 1_000_000, zoom = 6, center = { lng: 0, lat: 20 };
  const calls: Call[] = [];
  vi.stubGlobal('navigator', {
    geolocation: { getCurrentPosition: (success: PositionCallback, error: PositionErrorCallback, options: PositionOptions) => calls.push({ success, error, options }) },
    ...(permission ? { permissions: { query: () => Promise.resolve({ state: permission }) } } : {})
  });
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
  const messages: string[] = [], details: string[] = [], busy: boolean[] = [];
  const controller = createLocationController({
    map, publish: { message: msg => messages.push(msg), detail: d => details.push(d), busy: b => busy.push(b) },
    isAborted: () => false, isMapFailed: () => false, now: () => nowMs, fixes: createFixStore(storage, () => nowMs), onClear, onJump
  });
  const byAccuracy = (precise: boolean) => calls.filter(call => call.options.enableHighAccuracy === precise).at(-1)!;
  return {
    controller, map, messages, details, busy, calls, pulses, storage,
    coarse: () => byAccuracy(false), precise: () => byAccuracy(true),
    advance(ms: number) { nowMs += ms; vi.advanceTimersByTime(ms); },
    pan(lng: number, lat: number) { center = { lng, lat }; }
  };
}

function memoryStorage() {
  const items = new globalThis.Map<string, string>();
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value); }, removeItem: (key: string) => { items.delete(key); } };
}

describe('location controller', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('asks for a coarse and a precise fix at once; an on-screen coarse fix jumps to zoom 10', () => {
    const h = createHarness();
    h.controller.locate();
    expect(h.calls.map(call => call.options)).toEqual([
      expect.objectContaining({ enableHighAccuracy: false, maximumAge: 0 }),
      expect.objectContaining({ enableHighAccuracy: true, maximumAge: 0 })
    ]);
    expect(h.messages.at(-1)).toBe('Locating…');
    h.coarse().success(fix(6.2, 45.9, 2_000));
    expect(h.map.jumpTo).toHaveBeenCalledWith({ center: [6.2, 45.9], zoom: 10 });
    expect(h.busy).toEqual([true, false]);
    expect(h.messages.at(-1)).toBe('');
  });

  it('reports where each jump put the map, so a model that does not cover it can give way', () => {
    const jumps: { lat: number; lon: number }[] = [];
    const h = createHarness(undefined, null, undefined, at => jumps.push(at));
    h.controller.locate();
    h.coarse().success(fix(6.2, 45.9, 2_000));
    h.precise().success(fix(7, 45, 10));
    expect(jumps).toEqual([{ lat: 45.9, lon: 6.2 }, { lat: 45, lon: 7 }]);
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

  it('reset drops the held fix and its timer; the stored fix stays for the next tap', () => {
    const h = createHarness();
    h.controller.locate();
    h.coarse().success(fix(6, 45, 40_000));
    h.controller.reset();
    h.advance(3_000);
    expect(h.map.jumpTo).not.toHaveBeenCalled();
    h.controller.locate();
    expect(h.calls).toHaveLength(4);
    h.advance(3_000);
    expect(h.map.jumpTo).toHaveBeenCalledWith({ center: [6, 45], zoom: 10 });
  });

  it('a tap on a later visit within TTL jumps to the last known fix at once, unlabeled, and the fresh fix moves it abroad', () => {
    const first = createHarness();
    first.controller.locate();
    first.precise().success(fix(6, 45, 30));
    const later = createHarness(first.storage);
    later.advance(6 * 3_600_000);
    later.controller.locate();
    expect(later.map.jumpTo).toHaveBeenCalledWith({ center: [6, 45], zoom: 10 });
    expect(later.calls.map(call => call.options.enableHighAccuracy)).toEqual([true]);
    expect(later.busy).toEqual([false]);
    expect(later.messages.at(-1)).toBe('');
    // Stale fix abroad: the fresh precise fix moves the camera.
    later.precise().success(fix(168.7, -45, 30, 1_000_000 + 6 * 3_600_000));
    expect(later.map.jumpTo).toHaveBeenLastCalledWith({ center: [168.7, -45], zoom: 10 });
    expect(later.messages.at(-1)).toBe('');
  });

  it('an expired fix is purged and neither warm-jumps nor seeds Nearby', () => {
    const first = createHarness();
    first.controller.locate();
    first.precise().success(fix(6, 45, 30));
    const later = createHarness(first.storage);
    later.advance(MAX_FIX_AGE_MS + 1);
    const near = vi.fn();
    later.controller.position(near);
    expect(near).not.toHaveBeenCalled();
    expect(first.storage.getItem('av.fix.v1')).toBeNull();
    later.controller.locate();
    expect(later.map.jumpTo).not.toHaveBeenCalled();
    expect(later.messages.at(-1)).toBe('Locating…');
    expect(later.calls.map(call => call.options.enableHighAccuracy)).toEqual([false, true]);
  });

  it('a jump to the stored fix is unlabeled; a failed correction names it with its age and the error detail', () => {
    const first = createHarness();
    first.controller.locate();
    first.precise().success(fix(6, 45, 30));
    const later = createHarness(first.storage);
    later.advance(2 * 3_600_000);
    later.controller.locate();
    expect(later.messages.at(-1)).toBe('');
    later.precise().error(failure(3, 'Timed out'));
    expect(later.messages.at(-1)).toBe('Last known location · 2 h ago');
    expect(later.details.at(-1)).toBe('Timed out');
  });

  it('a stored fix under a minute old at the tap (the background prime) stays unnamed when the correction times out', () => {
    const first = createHarness();
    first.controller.locate();
    first.precise().success(fix(6, 45, 30));
    const later = createHarness(first.storage);
    later.advance(59_000);
    later.controller.locate();
    expect(later.map.jumpTo).toHaveBeenCalledWith({ center: [6, 45], zoom: 10 });
    later.advance(10_000);
    later.precise().error(failure(3, 'Timed out'));
    expect(later.messages).toEqual(['']);
  });

  it('a wide stored fix jumped to before the precise fix fails is named with its age', () => {
    const first = createHarness();
    first.controller.locate();
    first.coarse().success(fix(6, 45, 40_000));
    first.advance(3_000);
    const later = createHarness(first.storage);
    later.advance(3_600_000);
    later.controller.locate();
    later.coarse().error(failure(3, 'Timed out'));
    later.precise().error(failure(2, 'Unavailable'));
    expect(later.map.jumpTo).toHaveBeenCalledWith({ center: [6, 45], zoom: 10 });
    expect(later.messages.at(-1)).toBe('Last known location · 1 h ago');
    expect(later.details.at(-1)).toBe('Unavailable');
  });

  it('a wide stored fix stands in as the held coarse fix', () => {
    const first = createHarness();
    first.controller.locate();
    first.coarse().success(fix(6, 45, 40_000));
    first.advance(3_000);
    const later = createHarness(first.storage);
    later.advance(3_600_000);
    later.controller.locate();
    expect(later.map.jumpTo).not.toHaveBeenCalled();
    expect(later.calls).toHaveLength(2);
    later.advance(3_000);
    expect(later.map.jumpTo).toHaveBeenCalledWith({ center: [6, 45], zoom: 10 });
    expect(later.messages.at(-1)).toBe('');
    later.precise().success(fix(6, 45, 30, 1_000_000 + 3_603_000));
    expect(later.messages.at(-1)).toBe('');
  });

  it('a denial after a warm jump erases the stored fix and says so', () => {
    const first = createHarness();
    first.controller.locate();
    first.precise().success(fix(6, 45, 30));
    const later = createHarness(first.storage);
    later.advance(3_600_000);
    later.controller.locate();
    expect(later.messages.at(-1)).toBe('');
    later.precise().error(failure(1, 'Denied'));
    expect(first.storage.getItem('av.fix.v1')).toBeNull();
    expect(later.messages.at(-1)).toBe('Location permission denied');
  });

  it('the search shares the coarse request in flight, answers from the stored fix at once, and again once a fresh fix moves it abroad', () => {
    const h = createHarness();
    h.controller.locate();
    const near = vi.fn();
    h.controller.position(near);
    expect(h.calls).toHaveLength(2);
    h.coarse().success(fix(6, 45, 2_000));
    expect(near.mock.calls).toEqual([[expect.objectContaining({ lon: 6, lat: 45 })]]);
    const later = vi.fn();
    h.controller.position(later);
    expect(later.mock.calls).toEqual([[expect.objectContaining({ lon: 6, lat: 45 })]]);
    expect(h.calls).toHaveLength(3);
    // Overlapping the stored fix: no re-rank. Six hours later, abroad: the list follows.
    h.coarse().success(fix(6.01, 45, 500, 1_000_500));
    expect(later).toHaveBeenCalledTimes(1);
    h.advance(6 * 3_600_000);
    const travelled = vi.fn();
    h.controller.position(travelled);
    h.coarse().success(fix(168.7, -45, 500, 1_000_000 + 6 * 3_600_000));
    expect(travelled.mock.calls.map(([at]) => at && [at.lon, at.lat])).toEqual([[6.01, 45], [168.7, -45]]);
  });

  it('keeps a precise stored answer when the coarse fix overlaps it, and answers at once while a request is in flight', () => {
    const h = createHarness();
    h.controller.locate();
    h.precise().success(fix(6.001, 45, 30));
    h.controller.locate();
    const steady = vi.fn();
    h.controller.position(steady);
    expect(steady).toHaveBeenCalledTimes(1);
    h.coarse().success(fix(6.01, 45, 1_500, 1_000_200));
    expect(steady.mock.calls.map(([at]) => at.lon)).toEqual([6.001]);
  });

  it('a timeout with nothing answered gives the precise fix stored meanwhile', () => {
    const h = createHarness();
    h.controller.locate();
    const late = vi.fn();
    h.controller.position(late);
    expect(late).not.toHaveBeenCalled();
    h.precise().success(fix(6, 45, 30));
    h.coarse().error(failure(3, 'Timeout'));
    expect(late.mock.calls).toEqual([[expect.objectContaining({ lon: 6, lat: 45 })]]);
  });

  it('a denial takes back the stored answer; a timeout leaves it', () => {
    const h = createHarness();
    h.controller.locate();
    h.precise().success(fix(6, 45, 30));
    const slow = vi.fn();
    h.controller.position(slow);
    h.coarse().error(failure(3, 'Timeout'));
    expect(slow.mock.calls).toEqual([[expect.objectContaining({ lon: 6, lat: 45 })]]);
    const denied = vi.fn();
    h.controller.position(denied);
    h.coarse().error(failure(1, 'Denied'));
    expect(denied.mock.calls.at(-1)).toEqual([null]);
    expect(h.storage.getItem('av.fix.v1')).toBeNull();
  });

  it('prime erases the stored fix once location is denied, and refreshes it while allowed', async () => {
    const first = createHarness();
    first.controller.locate();
    first.precise().success(fix(6, 45, 30));
    const denied = createHarness(first.storage, 'denied');
    denied.controller.prime(false);
    await vi.runAllTimersAsync();
    expect(first.storage.getItem('av.fix.v1')).toBeNull();

    const fresh = createHarness(memoryStorage(), 'granted');
    fresh.controller.locate();
    fresh.precise().success(fix(6, 45, 30));
    const stale = createHarness(fresh.storage, 'granted');
    stale.controller.prime(true);
    await vi.runAllTimersAsync();
    expect(stale.calls.map(call => call.options.enableHighAccuracy)).toEqual([false]);
  });

  it('reset lets the search stop waiting on a request the page outlived', () => {
    const h = createHarness();
    const near = vi.fn();
    h.controller.position(near);
    h.controller.reset();
    expect(near.mock.calls).toEqual([[null]]);
    h.controller.position(() => {});
    expect(h.calls).toHaveLength(2);
  });

  it('clear erases the stored fix, cancels in-flight lookups, clears status, and runs onClear', () => {
    const onClear = vi.fn();
    const first = createHarness();
    first.controller.locate();
    first.precise().success(fix(6, 45, 30));
    const later = createHarness(first.storage, null, onClear);
    later.advance(3_600_000);
    later.controller.locate();
    expect(later.messages.at(-1)).toBe('');
    expect(later.controller.clear()).toBe(true);
    later.precise().success(fix(6, 45, 20));
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(first.storage.getItem('av.fix.v1')).toBeNull();
    expect(later.messages.at(-1)).toBe('');
    expect(later.busy.at(-1)).toBe(false);
    // Subsequent locate starts cold rather than reusing the cleared fix.
    later.controller.locate();
    expect(later.messages.at(-1)).toBe('Locating…');
    expect(later.calls.slice(-2).map(call => call.options.enableHighAccuracy)).toEqual([false, true]);
  });

  it('ignores late permissions and positions after clearing or leaving the page', async () => {
    const h = createHarness(memoryStorage(), 'granted');
    h.controller.prime(true);
    h.controller.clear();
    await vi.runAllTimersAsync();
    expect(h.calls).toHaveLength(0);
    h.controller.locate();
    h.controller.dispose();
    h.precise().success(fix(6, 45, 20));
    expect(h.storage.getItem('av.fix.v1')).toBeNull();
  });

  it('primes the store only when location is already allowed, and a tap meanwhile joins that request', async () => {
    const asking = createHarness(memoryStorage(), 'prompt');
    asking.controller.prime(true);
    await vi.runAllTimersAsync();
    expect(asking.calls).toHaveLength(0);

    const h = createHarness(memoryStorage(), 'granted');
    h.controller.prime(false);
    await vi.runAllTimersAsync();
    expect(h.calls).toHaveLength(0);
    h.controller.prime(true);
    await vi.runAllTimersAsync();
    expect(h.calls.map(call => call.options.enableHighAccuracy)).toEqual([false]);
    h.controller.locate();
    expect(h.calls.map(call => call.options.enableHighAccuracy)).toEqual([false, true]);
    h.coarse().success(fix(6, 45, 2_000));
    expect(h.map.jumpTo).toHaveBeenCalledWith({ center: [6, 45], zoom: 10 });
  });

  it('routes locate() through moveToSpot, keeps destination zoom during the ease, and still refines beyondRefine', () => {
    const nowMs = 1_000_000;
    let zoom = 6, center = { lng: 0, lat: 20 };
    const calls: Call[] = [];
    const listeners = new globalThis.Map<string, Set<(event?: unknown) => void>>();
    const emit = (type: string, event?: unknown) => { for (const cb of [...(listeners.get(type) ?? [])]) cb(event); };
    vi.stubGlobal('navigator', {
      geolocation: { getCurrentPosition: (success: PositionCallback, error: PositionErrorCallback, options: PositionOptions) => calls.push({ success, error, options }) }
    });
    vi.stubGlobal('document', { createElement: () => ({ style: {}, setAttribute() {}, remove: vi.fn() }) });
    const map = {
      getZoom: () => zoom,
      getCenter: () => center,
      getMinZoom: () => 2,
      stop: vi.fn(() => { emit('moveend', { spotCamera: true }); }),
      jumpTo: vi.fn((opts: { center: [number, number]; zoom: number }, eventData?: unknown) => {
        emit('movestart', eventData);
        center = { lng: opts.center[0], lat: opts.center[1] };
        zoom = opts.zoom;
        emit('moveend', eventData);
      }),
      flyTo: vi.fn((_opts: { center: [number, number]; zoom: number }, eventData?: unknown) => {
        emit('movestart', eventData);
      }),
      easeTo: vi.fn((_opts: { center: [number, number]; zoom: number }, eventData?: unknown) => {
        emit('movestart', eventData);
      }),
      project: ([lng, lat]: [number, number]) => ({ x: lng * 100, y: lat * 100 }),
      on: (type: string, cb: (event?: unknown) => void) => {
        let set = listeners.get(type);
        if (!set) listeners.set(type, set = new Set());
        set.add(cb);
      },
      off: (type: string, cb: (event?: unknown) => void) => { listeners.get(type)?.delete(cb); },
      getContainer: () => ({ clientWidth: 400, clientHeight: 800, append: () => {} })
    } as unknown as Map;
    const controller = createLocationController({
      map, publish: { message() {}, detail() {}, busy() {} },
      isAborted: () => false, isMapFailed: () => false, now: () => nowMs, fixes: createFixStore(memoryStorage(), () => nowMs)
    });

    controller.locate();
    const coarse = calls.find(c => !c.options.enableHighAccuracy)!;
    const precise = calls.find(c => c.options.enableHighAccuracy)!;

    // Long jump (> 150 km) jumps to zoom 9.5 then eases to zoom 10; map.getZoom() is still 9.5 mid-ease.
    coarse.success(fix(6, 45, 2_000));
    expect(map.jumpTo).toHaveBeenCalledWith({ center: [6, 45], zoom: 9.5 }, { spotCamera: true });
    expect(map.easeTo).toHaveBeenCalledWith({ center: [6, 45], zoom: 10, duration: 260 }, { spotCamera: true });
    expect(zoom).toBe(9.5);

    // Precise fix arrives mid-ease beyond refine threshold (1° > 0.6°): cameraAtTarget() stays true and refines at zoom 10 via short flyTo.
    precise.success(fix(7, 45, 10));
    expect(map.flyTo).toHaveBeenCalledWith(
      expect.objectContaining({ center: [7, 45], zoom: 10, curve: 1.15, duration: expect.any(Number) }),
      { spotCamera: true }
    );
    const flyOpts = (map.flyTo as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0] as { duration: number };
    expect(flyOpts.duration).toBeGreaterThan(0);
    expect(flyOpts.duration).toBeLessThanOrEqual(650);
    expect(flyOpts).not.toHaveProperty('maxDuration');
  });
});
