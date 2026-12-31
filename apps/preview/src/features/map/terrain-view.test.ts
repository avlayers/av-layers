// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import type { Map as MapLibre, TerrainSpecification } from 'maplibre-gl';
import { TERRAIN_BACKDROP_ID, TERRAIN_RELIEF_ID, TERRAIN_SOURCE_ID } from './basemap';
import { DEM_PACK_ZOOM } from '@av/packs/sources';
import { drawnHeight, exitTerrain, installTerrainView, TERRAIN_EXAGGERATION } from './terrain-view';

function mount(pitch = 48, prepare?: (signal: AbortSignal) => Promise<void>, offset?: () => [number, number] | undefined) {
  const controller = new AbortController(), hint = vi.fn(), events = new Map<string, (...args: unknown[]) => void>();
  const button = document.createElement('button'), pad = document.createElement('button');
  const getDrawnElevationForLngLat = vi.fn<() => number | undefined>(() => 0);
  const source = { type: 'raster-dem', encoding: 'terrarium', minzoom: 0, maxzoom: 15 };
  const loaded = vi.fn(() => true);
  let mesh: (typeof source & { loaded: typeof loaded }) | undefined;
  let terrain: TerrainSpecification | null = null, backdrop = false;
  const samplerPerTile = new Map<string, (() => number) | null>([['parent', () => 0]]);
  const getCoverageIndex = vi.fn<() => { samplerPerTile: typeof samplerPerTile } | null>(() => ({ samplerPerTile }));
  const gl = { bindFramebuffer: vi.fn(), FRAMEBUFFER: 0x8d40 };
  const canvas = document.createElement('div');
  const map = {
    getCanvasContainer: () => canvas,
    getCanvas: () => ({ getContext: () => gl }),
    on: (event: string, fn: (...args: unknown[]) => void) => events.set(event, fn),
    off: (event: string, fn?: (...args: unknown[]) => void) => { if (!fn || events.get(event) === fn) events.delete(event); },
    getSource: (id: string) => id === TERRAIN_SOURCE_ID ? { serialize: () => source } : mesh,
    addSource: vi.fn((_id: string, spec: typeof source) => { mesh = { ...spec, loaded }; }),
    removeSource: vi.fn(() => { mesh = undefined; }),
    getLayer: () => backdrop,
    addLayer: vi.fn(() => { backdrop = true; }),
    removeLayer: vi.fn(() => { backdrop = false; }),
    getPaintProperty: () => 'ramp',
    getTerrain: () => terrain, setTerrain: vi.fn((value: TerrainSpecification | null) => { terrain = value; }),
    getCenter: () => ({ lng: 7, lat: 46 }), terrain: { getDrawnElevationForLngLat, getCoverageIndex },
    getZoom: () => 12.4, triggerRepaint: vi.fn(),
    getBounds: () => ({ getWest: () => -0.01, getEast: () => 0.01, getSouth: () => -0.02, getNorth: () => 0.02 }),
    getPitch: () => pitch, getMaxPitch: () => 60, getBearing: () => 31,
    stop: vi.fn(), isMoving: () => false, easeTo: vi.fn(), jumpTo: vi.fn()
  };
  const view = map as unknown as MapLibre;
  const flat = installTerrainView(view, button, pad, controller.signal, hint, vi.fn(), prepare, offset);
  return { controller, loaded, samplerPerTile, getCoverageIndex, gl, map, view, flat, hint, events, source, button, pad, getDrawnElevationForLngLat };
}

afterEach(() => {
  vi.useRealTimers();
  window.dispatchEvent(new Event('online'));
});

it('loads a separate mesh only on demand and respects genuine zero and drawn parent coverage', () => {
  const { map, gl, button, source, events, view, getDrawnElevationForLngLat } = mount(0);
  expect(map.addSource).not.toHaveBeenCalled();
  button.click();
  expect(map.getTerrain()?.exaggeration).toBe(0);
  expect(map.easeTo).not.toHaveBeenCalled();
  expect(button.getAttribute('aria-busy')).toBe('true');
  events.get('render')!();
  expect(events.has('render')).toBe(false);
  const mesh = map.getTerrain()!;
  expect(map.addLayer).toHaveBeenCalledWith({ id: TERRAIN_BACKDROP_ID, type: 'color-relief', source: mesh.source,
    paint: { 'color-relief-color': 'ramp', resampling: 'nearest' } }, TERRAIN_RELIEF_ID);
  expect(mesh.source).not.toBe(TERRAIN_SOURCE_ID);
  expect(map.addSource).toHaveBeenCalledWith(mesh.source, source);
  expect(mesh.exaggeration).toBe(TERRAIN_EXAGGERATION);
  expect(button.textContent).toBe(`2D${TERRAIN_EXAGGERATION}×`);
  expect(map.easeTo).toHaveBeenCalledWith({ pitch: 48, duration: 240, offset: [0, 0] }, { terrainCamera: true });
  events.get('idle')!();
  expect(drawnHeight(view, 7, 46)).toBe(0);
  getDrawnElevationForLngLat.mockReturnValue(125);
  expect(drawnHeight(view, 7, 46)).toBe(125);
  expect(button.getAttribute('aria-pressed')).toBe('true');
  button.click();
  expect(button.textContent).toBe('3D');
  expect(map.jumpTo).toHaveBeenCalledWith({ pitch: 0 }, { terrainCamera: true });
  expect(map.getTerrain()).toBeNull();
  expect(map.removeLayer.mock.invocationCallOrder[0]).toBeLessThan(map.removeSource.mock.invocationCallOrder[0]!);
  expect(map.removeSource).toHaveBeenCalledWith(mesh.source);
  expect(gl.bindFramebuffer).toHaveBeenCalledWith(gl.FRAMEBUFFER, null);
  expect(gl.bindFramebuffer.mock.invocationCallOrder[0]).toBeGreaterThan(map.setTerrain.mock.invocationCallOrder.at(-1)!);
  expect(events.size).toBe(0);
});

it.each(['idle', 'timeout', 'style.load', 'webglcontextlost', 'renderer', 'activation'])('recovers once on %s failure without leaving a tilted map', reason => {
  vi.useFakeTimers();
  const { map, view, button, events, hint, getDrawnElevationForLngLat } = mount();
  if (reason === 'activation') map.setTerrain.mockImplementationOnce(() => { throw new Error('setup'); });
  button.click();
  events.get('render')?.();
  getDrawnElevationForLngLat.mockReturnValue(undefined);
  events.get('moveend')?.();
  events.get(reason)?.();
  if (reason === 'webglcontextlost') {
    button.click();
    exitTerrain(view);
    vi.advanceTimersByTime(10000);
    expect(map.setTerrain).toHaveBeenCalledTimes(2);
    expect(map.removeSource).not.toHaveBeenCalled();
    events.get('style.load')!();
  }
  if (reason === 'renderer') exitTerrain(view);
  vi.advanceTimersByTime(10000);
  expect(hint).toHaveBeenCalledExactlyOnceWith('3D unavailable');
  expect(map.getTerrain()).toBeNull();
  expect(map.jumpTo).toHaveBeenCalledTimes(reason === 'activation' ? 0 : 1);
  expect(map.removeSource).toHaveBeenCalledOnce();
  expect(events.size).toBe(0);
});

it('prioritises the sampled parent for one frame only when the pitched view fits', () => {
  const { map, source, events, button, controller, loaded, samplerPerTile } = mount(0);
  map.getBounds = () => ({ getWest: () => 29.38, getEast: () => 29.43, getSouth: () => -29.11, getNorth: () => -29.02 });
  samplerPerTile.set('waiting', null);
  button.click();
  const mesh = map.getSource('terrain-mesh');
  loaded.mockReturnValueOnce(false);
  events.get('render')!();
  expect(mesh).toMatchObject({ minzoom: 10, maxzoom: 10 });
  events.get('render')!();
  expect(mesh).toMatchObject(source);
  expect(map.triggerRepaint).toHaveBeenCalledOnce();
  events.get('render')!();
  expect(map.triggerRepaint).toHaveBeenCalledOnce();
  expect(map.easeTo).not.toHaveBeenCalled();
  samplerPerTile.set('waiting', () => 0);
  events.get('render')!();
  expect(map.easeTo).toHaveBeenCalledOnce();
  controller.abort();
});

it('keeps the normal fallback order near the edge of the first terrain tile', () => {
  const { map, source, button, controller } = mount(0);
  map.getBounds = () => ({ getWest: () => 0.005, getEast: () => 0.04, getSouth: () => -29.11, getNorth: () => -29.02 });
  button.click();
  expect(map.getSource('terrain-mesh')).toMatchObject(source);
  controller.abort();
});

it('caps tilt, reserves ordinary arrows for time and distinguishes compass reset from disposal', () => {
  const { map, view, button, pad, events, flat, controller, hint } = mount();
  button.click();
  events.get('render')!();
  pad.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
  expect(map.easeTo).not.toHaveBeenCalled();
  pad.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true }));
  expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ bearing: 16 }), { terrainCamera: 'orbit' });
  pad.click();
  expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ pitch: 60 }), { terrainCamera: 'orbit' });
  flat(true);
  expect(map.jumpTo).toHaveBeenCalledWith({ bearing: 0, pitch: 0 }, { terrainCamera: true });
  button.click();
  controller.abort();
  exitTerrain(view);
  button.click();
  expect(map.jumpTo).toHaveBeenCalledOnce();
  expect(map.removeSource).toHaveBeenCalledTimes(2);
  expect(map.getTerrain()).toBeNull();
  expect(hint).not.toHaveBeenCalled();
  expect(events.size).toBe(0);
});

it('keeps an existing tilt and accepts Shift arrows immediately without stealing OS shortcuts', () => {
  const { map, button, pad, events } = mount(32);
  const down = (target: HTMLElement, extra = {}) => {
    const event = new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, cancelable: true, ...extra });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(down(button)).toBe(false);
  button.click();
  expect(down(button)).toBe(false);
  events.get('render')!();
  expect(map.easeTo).not.toHaveBeenCalled();
  expect(down(button)).toBe(true);
  expect(map.easeTo.mock.calls[0]![0].pitch).toBe(22);
  for (const target of [button, pad]) {
    for (const extra of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) expect(down(target, extra)).toBe(false);
  }
  expect(map.easeTo).toHaveBeenCalledOnce();
});

it.each(['second press', 'movestart', 'webglcontextlost', 'timeout', 'abort'])('keeps the flat forecast while 3D loads and cancels on %s', async reason => {
  vi.useFakeTimers();
  let finish!: () => void;
  const first = new Promise<void>(resolve => { finish = resolve; });
  const prepare = vi.fn().mockReturnValueOnce(first).mockResolvedValue(undefined);
  const { map, controller, events, hint, button } = mount(0, prepare);
  button.click();
  expect(button.getAttribute('aria-busy')).toBe('true');
  expect(map.getTerrain()?.exaggeration).toBe(0);
  events.get('render')!();
  events.get('idle')!({ type: 'idle' });
  expect(map.easeTo).not.toHaveBeenCalled();
  if (reason === 'second press') button.click();
  else if (reason === 'abort') controller.abort();
  else if (reason === 'timeout') vi.advanceTimersByTime(5000);
  else events.get(reason)!();
  if (reason === 'webglcontextlost') events.get('style.load')!();
  expect(button.hasAttribute('aria-busy')).toBe(false);
  expect(prepare.mock.calls[0]![0].aborted).toBe(true);
  expect(events.size).toBe(0);
  expect(hint).toHaveBeenCalledTimes(reason === 'timeout' || reason === 'webglcontextlost' ? 1 : 0);
  finish();
  await first;
  expect(map.getTerrain()).toBeNull();
  if (reason === 'abort') return;
  button.click();
  await Promise.resolve();
  expect(map.getTerrain()?.exaggeration).toBe(0);
  button.click();
  button.click();
  expect(prepare).toHaveBeenCalledTimes(3);
  await Promise.resolve();
  events.get('render')!();
  expect(map.getTerrain()?.exaggeration).toBe(TERRAIN_EXAGGERATION);
  controller.abort();
});

it('discards prepared Fields after a renderer failure or failed activation and allows a retry', async () => {
  const prepare = vi.fn(async (_signal: AbortSignal) => {});
  const { map, controller, button, view, hint } = mount(0, prepare);
  button.click();
  exitTerrain(view);
  expect(prepare.mock.calls[0]![0].aborted).toBe(true);
  map.addSource.mockImplementationOnce(() => { throw new Error('no mesh'); });
  button.click();
  await Promise.resolve();
  expect(prepare).toHaveBeenCalledOnce();
  expect(button.hasAttribute('aria-busy')).toBe(false);
  expect(map.getTerrain()).toBeNull();
  expect(hint).toHaveBeenCalledTimes(2);
  button.click();
  await Promise.resolve();
  expect(map.getTerrain()).toBeTruthy();
  controller.abort();
});

it.each(['render', 'idle', 'timeout'])('releases a partial view on %s without waiting indefinitely for an edge', reason => {
  vi.useFakeTimers();
  const { button, map, events, samplerPerTile, controller } = mount(0);
  samplerPerTile.set('edge', null);
  button.click();
  events.get('render')!();
  expect(map.easeTo).not.toHaveBeenCalled();
  if (reason === 'render') samplerPerTile.set('edge', () => 0);
  if (reason === 'timeout') vi.advanceTimersByTime(10000);
  else events.get(reason)!();
  expect(map.easeTo).toHaveBeenCalledOnce();
  expect(events.has('render')).toBe(false);
  expect(button.hasAttribute('aria-busy')).toBe(false);
  controller.abort();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['move', 'toggle', 'abort', 'missing', 'renderer'])('cancels mesh loading on %s without a late camera move', reason => {
  vi.useFakeTimers();
  const { map, button, events, getDrawnElevationForLngLat, controller, hint, view } = mount(0);
  button.click();
  if (reason === 'move') events.get('movestart')!();
  if (reason === 'toggle') button.click();
  if (reason === 'abort') controller.abort();
  if (reason === 'renderer') exitTerrain(view);
  if (reason === 'missing') getDrawnElevationForLngLat.mockReturnValue(undefined);
  vi.advanceTimersByTime(10000);
  expect(events.size).toBe(0);
  expect(hint).toHaveBeenCalledTimes(reason === 'missing' || reason === 'renderer' ? 1 : 0);
  expect(map.getTerrain()).toBeNull();
  expect(map.removeLayer).toHaveBeenCalledOnce();
  expect(map.removeSource).toHaveBeenCalledOnce();
  expect(map.easeTo).not.toHaveBeenCalled();
  expect(map.jumpTo).not.toHaveBeenCalled();
});

it('pivots around the exposed Glide map in both directions', () => {
  const { button, map, events } = mount(0, undefined, () => [0, -190]);
  button.click();
  events.get('render')!();
  button.click();
  expect(map.easeTo.mock.calls.map(([view]) => view)).toEqual([
    { pitch: 48, duration: 240, offset: [0, -190] },
    { pitch: 0, duration: 0, offset: [0, -190] }
  ]);
});

it('lets a pin take the first press while loading and keeps it in 3D once raised', () => {
  const { map, button, events, controller } = mount(0);
  const pin = map.getCanvasContainer().appendChild(document.createElement('div'));
  pin.onpointerdown = event => event.stopPropagation();
  button.click();
  pin.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  expect(map.getTerrain()).toBeNull();
  expect(map.easeTo).not.toHaveBeenCalled();
  expect(events.size).toBe(0);
  button.click();
  events.get('render')!();
  pin.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  expect(map.getTerrain()?.exaggeration).toBe(TERRAIN_EXAGGERATION);
  controller.abort();
});

const Z14_BOUNDS = () => ({ getWest: () => 29.4, getEast: () => 29.41, getSouth: () => -29.115, getNorth: () => -29.105 });

it('clamps firstParent and mesh maxzoom to DEM_PACK_ZOOM when offline at z14 and raises 3D using z10', () => {
  window.dispatchEvent(new Event('offline'));
  const { map, source, events, button, controller, hint, samplerPerTile, getDrawnElevationForLngLat } = mount(0);
  map.getZoom = () => 14.4;
  map.getBounds = Z14_BOUNDS;
  samplerPerTile.clear();
  samplerPerTile.set('z10', null);
  getDrawnElevationForLngLat.mockReturnValue(undefined);
  button.click();
  const mesh = map.getSource('terrain-mesh');
  expect(mesh).toMatchObject({ minzoom: DEM_PACK_ZOOM, maxzoom: DEM_PACK_ZOOM });
  events.get('render')!();
  expect(mesh).toMatchObject({ ...source, maxzoom: DEM_PACK_ZOOM });
  expect(map.triggerRepaint).toHaveBeenCalledOnce();
  expect(map.easeTo).not.toHaveBeenCalled();
  expect(hint).not.toHaveBeenCalled();
  samplerPerTile.set('z10', () => 420);
  getDrawnElevationForLngLat.mockReturnValue(420);
  events.get('render')!();
  expect(map.getTerrain()?.exaggeration).toBe(TERRAIN_EXAGGERATION);
  expect(map.easeTo).toHaveBeenCalledOnce();
  expect(button.hasAttribute('aria-busy')).toBe(false);
  expect(hint).not.toHaveBeenCalled();
  controller.abort();
});

it('caps terrain-mesh maxzoom to DEM_PACK_ZOOM offline at z14 when straddling a z10 tile boundary', () => {
  window.dispatchEvent(new Event('offline'));
  const { map, source, events, button, controller, hint } = mount(0);
  map.getZoom = () => 14.4;
  button.click();
  expect(map.addSource).toHaveBeenCalledWith('terrain-mesh', { ...source, maxzoom: DEM_PACK_ZOOM });
  expect(map.getSource('terrain-mesh')).toMatchObject({ ...source, maxzoom: DEM_PACK_ZOOM });
  events.get('render')!();
  expect(map.getTerrain()?.exaggeration).toBe(TERRAIN_EXAGGERATION);
  expect(map.easeTo).toHaveBeenCalledOnce();
  expect(hint).not.toHaveBeenCalled();
  controller.abort();
});

it('yields in covered() without failing when online z12 tiles 404 and samplerPerTile is empty', () => {
  const { map, source, events, button, controller, hint, samplerPerTile, getDrawnElevationForLngLat } = mount(0);
  map.getZoom = () => 14.4;
  map.getBounds = Z14_BOUNDS;
  samplerPerTile.clear();
  getDrawnElevationForLngLat.mockReturnValue(undefined);
  button.click();
  const mesh = map.getSource('terrain-mesh');
  expect(mesh).toMatchObject({ minzoom: 12, maxzoom: 12 });
  events.get('render')!();
  expect(mesh).toMatchObject(source);
  expect(map.triggerRepaint).toHaveBeenCalledOnce();
  expect(hint).not.toHaveBeenCalled();
  expect(map.getTerrain()?.exaggeration).toBe(0);
  expect(button.getAttribute('aria-busy')).toBe('true');
  events.get('render')!();
  expect(hint).not.toHaveBeenCalled();
  expect(map.getTerrain()?.exaggeration).toBe(0);
  samplerPerTile.set('z10', () => 420);
  getDrawnElevationForLngLat.mockReturnValue(420);
  events.get('render')!();
  expect(map.getTerrain()?.exaggeration).toBe(TERRAIN_EXAGGERATION);
  expect(map.easeTo).toHaveBeenCalledOnce();
  expect(hint).not.toHaveBeenCalled();
  controller.abort();
});

it('yields on same-frame render then idle after covered() restores range and succeeds once z10 draws', () => {
  const { map, source, events, button, controller, hint, samplerPerTile, getDrawnElevationForLngLat } = mount(0);
  map.getZoom = () => 14.4;
  map.getBounds = Z14_BOUNDS;
  samplerPerTile.clear();
  samplerPerTile.set('z13', null);
  getDrawnElevationForLngLat.mockReturnValue(undefined);
  button.click();
  const mesh = map.getSource('terrain-mesh');
  expect(mesh).toMatchObject({ minzoom: 12, maxzoom: 12 });
  events.get('render')!();
  events.get('idle')!({ type: 'idle' });
  expect(mesh).toMatchObject(source);
  expect(map.triggerRepaint).toHaveBeenCalledOnce();
  expect(hint).not.toHaveBeenCalled();
  expect(map.getTerrain()?.exaggeration).toBe(0);
  expect(button.getAttribute('aria-busy')).toBe('true');
  samplerPerTile.clear();
  samplerPerTile.set('z10', () => 420);
  getDrawnElevationForLngLat.mockReturnValue(420);
  events.get('render')!();
  expect(map.getTerrain()?.exaggeration).toBe(TERRAIN_EXAGGERATION);
  expect(map.easeTo).toHaveBeenCalledOnce();
  expect(hint).not.toHaveBeenCalled();
  controller.abort();
});

it('clears the one-frame yield on the next render so a second idle fails immediately without waiting for timeout', () => {
  vi.useFakeTimers();
  const { map, source, events, button, hint, samplerPerTile, getDrawnElevationForLngLat } = mount(0);
  map.getZoom = () => 14.4;
  map.getBounds = Z14_BOUNDS;
  samplerPerTile.clear();
  samplerPerTile.set('z13', null);
  getDrawnElevationForLngLat.mockReturnValue(undefined);
  button.click();
  const mesh = map.getSource('terrain-mesh');
  events.get('render')!();
  events.get('idle')!({ type: 'idle' });
  expect(mesh).toMatchObject(source);
  expect(hint).not.toHaveBeenCalled();
  expect(button.getAttribute('aria-busy')).toBe('true');
  events.get('render')!();
  events.get('idle')!({ type: 'idle' });
  expect(hint).toHaveBeenCalledExactlyOnceWith('3D unavailable');
  expect(map.getTerrain()).toBeNull();
  expect(map.removeSource).toHaveBeenCalledOnce();
  expect(map.easeTo).not.toHaveBeenCalled();
  expect(button.hasAttribute('aria-busy')).toBe(false);
  expect(events.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it('restores range on idle when getCoverageIndex() was null and succeeds on the next z10 frame', () => {
  vi.useFakeTimers();
  const { map, source, events, button, controller, hint, samplerPerTile, getCoverageIndex, getDrawnElevationForLngLat } = mount(0);
  map.getZoom = () => 14.4;
  map.getBounds = Z14_BOUNDS;
  getCoverageIndex.mockReturnValue(null);
  getDrawnElevationForLngLat.mockReturnValue(undefined);
  button.click();
  const mesh = map.getSource('terrain-mesh');
  expect(mesh).toMatchObject({ minzoom: 12, maxzoom: 12 });
  events.get('render')!();
  expect(mesh).toMatchObject({ minzoom: 12, maxzoom: 12 });
  expect(map.triggerRepaint).not.toHaveBeenCalled();
  vi.advanceTimersByTime(4000);
  events.get('idle')!({ type: 'idle' });
  expect(mesh).toMatchObject(source);
  expect(map.triggerRepaint).toHaveBeenCalledOnce();
  expect(hint).not.toHaveBeenCalled();
  expect(map.getTerrain()?.exaggeration).toBe(0);
  expect(button.getAttribute('aria-busy')).toBe('true');
  samplerPerTile.clear();
  samplerPerTile.set('z10', () => 420);
  getCoverageIndex.mockReturnValue({ samplerPerTile });
  getDrawnElevationForLngLat.mockReturnValue(420);
  events.get('render')!();
  expect(map.getTerrain()?.exaggeration).toBe(TERRAIN_EXAGGERATION);
  expect(map.easeTo).toHaveBeenCalledOnce();
  expect(hint).not.toHaveBeenCalled();
  controller.abort();
});

it('tears down an uncovered offline area within the single 10 s timeout without re-arming or sticking aria-busy', () => {
  vi.useFakeTimers();
  window.dispatchEvent(new Event('offline'));
  const { map, source, events, button, hint, getCoverageIndex, getDrawnElevationForLngLat } = mount(0);
  map.getZoom = () => 14.4;
  map.getBounds = Z14_BOUNDS;
  getCoverageIndex.mockReturnValue(null);
  getDrawnElevationForLngLat.mockReturnValue(undefined);
  button.click();
  const mesh = map.getSource('terrain-mesh');
  expect(mesh).toMatchObject({ minzoom: DEM_PACK_ZOOM, maxzoom: DEM_PACK_ZOOM });
  vi.advanceTimersByTime(6000);
  events.get('idle')!({ type: 'idle' });
  expect(mesh).toMatchObject({ ...source, maxzoom: DEM_PACK_ZOOM });
  expect(hint).not.toHaveBeenCalled();
  expect(button.getAttribute('aria-busy')).toBe('true');
  vi.advanceTimersByTime(4000);
  expect(hint).toHaveBeenCalledExactlyOnceWith('3D unavailable');
  expect(map.getTerrain()).toBeNull();
  expect(map.removeSource).toHaveBeenCalledOnce();
  expect(map.easeTo).not.toHaveBeenCalled();
  expect(button.hasAttribute('aria-busy')).toBe(false);
  expect(button.getAttribute('aria-pressed')).toBe('false');
  expect(events.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});
