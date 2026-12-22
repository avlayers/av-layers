// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import type { Map as MapLibre, TerrainSpecification } from 'maplibre-gl';
import { TERRAIN_SOURCE_ID } from './basemap';
import { drawnHeight, exitTerrain, installTerrainView, TERRAIN_EXAGGERATION } from './terrain-view';

function mount() {
  const controller = new AbortController(), hint = vi.fn(), events = new Map<string, () => void>();
  const button = document.createElement('button'), pad = document.createElement('button');
  const getDrawnElevationForLngLat = vi.fn<() => number | undefined>(() => 0);
  const source = { type: 'raster-dem', encoding: 'terrarium' };
  let terrain: TerrainSpecification | null = null, mesh = false;
  const gl = { bindFramebuffer: vi.fn(), FRAMEBUFFER: 0x8d40 };
  const map = {
    getCanvas: () => ({ getContext: () => gl }),
    on: (event: string, fn: () => void) => events.set(event, fn),
    off: (event: string) => events.delete(event),
    getSource: (id: string) => id === TERRAIN_SOURCE_ID ? { serialize: () => source } : mesh,
    addSource: vi.fn(() => { mesh = true; }),
    removeSource: vi.fn(() => { mesh = false; }),
    getTerrain: () => terrain, setTerrain: vi.fn((value: TerrainSpecification | null) => { terrain = value; }),
    getCenter: () => ({ lng: 7, lat: 46 }), terrain: { getDrawnElevationForLngLat },
    getPitch: () => 48, getMaxPitch: () => 60, getBearing: () => 31,
    stop: vi.fn(), isMoving: () => false, easeTo: vi.fn(), jumpTo: vi.fn()
  };
  const view = map as unknown as MapLibre;
  const flat = installTerrainView(view, button, pad, controller.signal, hint, vi.fn());
  return { controller, gl, map, view, flat, hint, events, source, button, pad, getDrawnElevationForLngLat };
}

afterEach(() => vi.useRealTimers());

it('loads a separate mesh only on demand and respects genuine zero and drawn parent coverage', () => {
  const { map, gl, button, source, events, view, getDrawnElevationForLngLat } = mount();
  expect(map.addSource).not.toHaveBeenCalled();
  button.click();
  const mesh = map.getTerrain()!;
  expect(mesh.source).not.toBe(TERRAIN_SOURCE_ID);
  expect(map.addSource).toHaveBeenCalledWith(mesh.source, source);
  expect(mesh.exaggeration).toBe(TERRAIN_EXAGGERATION);
  expect(button.textContent).toBe(`2D${TERRAIN_EXAGGERATION}×`);
  expect(map.easeTo).toHaveBeenCalledWith({ pitch: 48, duration: 360 }, { terrainCamera: true });
  events.get('idle')!();
  expect(drawnHeight(view, 7, 46)).toBe(0);
  getDrawnElevationForLngLat.mockReturnValue(125);
  expect(drawnHeight(view, 7, 46)).toBe(125);
  expect(button.getAttribute('aria-pressed')).toBe('true');
  button.click();
  expect(button.textContent).toBe('3D');
  expect(map.jumpTo).toHaveBeenCalledWith({ pitch: 0 }, { terrainCamera: true });
  expect(map.getTerrain()).toBeNull();
  expect(map.removeSource).toHaveBeenCalledWith(mesh.source);
  expect(gl.bindFramebuffer).toHaveBeenCalledWith(gl.FRAMEBUFFER, null);
  expect(gl.bindFramebuffer.mock.invocationCallOrder[0]).toBeGreaterThan(map.setTerrain.mock.invocationCallOrder.at(-1)!);
  expect(events.size).toBe(0);
});

it.each(['idle', 'timeout', 'style.load', 'webglcontextlost', 'renderer', 'activation'])('recovers once on %s failure without leaving a tilted map', reason => {
  vi.useFakeTimers();
  const { map, view, button, events, hint, getDrawnElevationForLngLat } = mount();
  getDrawnElevationForLngLat.mockReturnValue(undefined);
  if (reason === 'activation') map.setTerrain.mockImplementationOnce(() => { throw new Error('setup'); });
  button.click();
  events.get('moveend')?.();
  events.get(reason)?.();
  if (reason === 'webglcontextlost') {
    button.click();
    exitTerrain(view);
    vi.advanceTimersByTime(10000);
    expect(map.setTerrain).toHaveBeenCalledOnce();
    expect(map.removeSource).not.toHaveBeenCalled();
    events.get('style.load')!();
  }
  if (reason === 'renderer') exitTerrain(view);
  vi.advanceTimersByTime(10000);
  expect(hint).toHaveBeenCalledExactlyOnceWith('3D unavailable');
  expect(map.getTerrain()).toBeNull();
  expect(map.jumpTo).toHaveBeenCalledOnce();
  expect(map.removeSource).toHaveBeenCalledOnce();
  expect(events.size).toBe(0);
});

it('caps tilt, reserves ordinary arrows for time and distinguishes compass reset from disposal', () => {
  const { map, view, button, pad, events, flat, controller, hint } = mount();
  button.click();
  pad.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
  expect(map.easeTo).toHaveBeenCalledOnce();
  pad.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true }));
  expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ bearing: 16 }), { terrainCamera: true });
  pad.click();
  expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ pitch: 60 }), { terrainCamera: true });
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
