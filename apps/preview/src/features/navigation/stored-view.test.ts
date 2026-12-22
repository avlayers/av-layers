import { describe, expect, it } from 'vitest';
import { MAP_MAX_ZOOM } from './query-model';
import { bareOpen, readStoredView, storeView } from './stored-view';

function memoryStorage(entries: Record<string, string> = {}) {
  const map = new Map(Object.entries(entries));
  return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); } };
}

describe('stored view', () => {
  it('stores the camera a URL wrote and reads it back, with the model Auto showed', () => {
    const storage = memoryStorage();
    storeView(storage, new URLSearchParams('model=auto&lat=45.8600&lon=6.2100&z=10.5'), 'icon-eu');
    expect(readStoredView(storage)).toEqual({ camera: { center: [6.21, 45.86], zoom: 10.5 }, auto: 'icon-eu' });
    storeView(storage, new URLSearchParams('model=gfs&lat=1&lon=2&z=3'), null);
    expect(readStoredView(storage)).toEqual({ camera: { center: [2, 1], zoom: 3 }, auto: null });
  });

  it('reads an invalid stored view as none, and holds zoom to the map range', () => {
    const view = (value: unknown) => readStoredView(memoryStorage({ 'av.view.v1': JSON.stringify(value) }));
    expect(view({ lat: '89', lon: '0', z: '3' })).toBeNull();
    expect(view({ lat: 'x', lon: '0', z: '3' })).toBeNull();
    expect(view({ lat: 1, lon: 0, z: 3 })).toBeNull();
    expect(view(null)).toBeNull();
    expect(readStoredView(memoryStorage({ 'av.view.v1': '{' }))).toBeNull();
    expect(readStoredView(null)).toBeNull();
    expect(view({ lat: '1', lon: '2', z: '40', auto: 'nope' })).toEqual({ camera: { center: [2, 1], zoom: MAP_MAX_ZOOM }, auto: null });
    expect(view({ lat: '1', lon: '2', z: '-3' })).toEqual({ camera: { center: [2, 1], zoom: 0 }, auto: null });
  });

  it('a bare open names no valid camera, model, site or route', () => {
    const bare = (search: string) => bareOpen(new URLSearchParams(search), false);
    expect(bare('')).toBe(true);
    expect(bare('perf=1&units=imperial')).toBe(true);
    expect(bare('lat=100&lon=0&z=3')).toBe(true);
    expect(bare('lat=45&lon=6&z=10')).toBe(false);
    expect(bare('model=gfs')).toBe(false);
    expect(bare('model=auto')).toBe(false);
    expect(bare('site=45.8,6.2')).toBe(false);
    expect(bare('route=abcd')).toBe(false);
    expect(bare('glide=45.8,6.2')).toBe(false);
  });
});
