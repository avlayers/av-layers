// @vitest-environment happy-dom
import type { CustomLayerInterface, Map as MapLibre } from 'maplibre-gl';
import { expect, it, vi } from 'vitest';
import { exitTerrain, TERRAIN_EXAGGERATION as scale } from '../map/terrain-view';
import { glideFlight } from './glide-flight';
import { glideMap } from './glide-map';
import { lowM } from './glide-scale';
import { lowPoint, type GlideFlight } from './glide-view';

vi.mock('../map/terrain-view', async original => ({
  ...await original<typeof import('../map/terrain-view')>(), exitTerrain: vi.fn()
}));

const flight = {
  path: [
    { xy: [179.999, 0], distance: 0, altitude: 110, ground: 100 },
    { xy: [180, 0], distance: 20, altitude: 95, ground: 90 },
    { xy: [180.001, 0], distance: 40, altitude: 80, ground: 0 }
  ],
  arrival: 80, loss: 30, distance: 40
};

function mount(linked = true) {
  const gl = {
    drawingBufferWidth: 1600, drawingBufferHeight: 1200,
    createProgram: () => ({}), createShader: () => ({}), shaderSource: vi.fn(), compileShader: vi.fn(),
    attachShader: vi.fn(), deleteShader: vi.fn(), linkProgram: vi.fn(), getProgramParameter: () => linked,
    getUniformLocation: vi.fn(), createVertexArray: () => ({}), createBuffer: () => ({}), bindVertexArray: vi.fn(),
    bindBuffer: vi.fn(), enableVertexAttribArray: vi.fn(), vertexAttribPointer: vi.fn(), vertexAttribDivisor: vi.fn(),
    useProgram: vi.fn(), bufferData: vi.fn(), uniformMatrix4fv: vi.fn(), uniform2f: vi.fn(), uniform1i: vi.fn(),
    depthMask: vi.fn(), drawArraysInstanced: vi.fn(), deleteProgram: vi.fn(), deleteBuffer: vi.fn(), deleteVertexArray: vi.fn()
  };
  let layer: CustomLayerInterface | undefined;
  const events = new Map<string, (e: { sourceId: string; tile: object }) => void>();
  const heights = new Map<number, number>([[-180.001, 100], [-180, 90], [-179.999, 0]]);
  const sample = vi.fn(({ lng }: { lng: number }) => {
    const m = heights.get(lng);
    return m === undefined ? undefined : m * scale;
  });
  const pins = vi.fn(), moving = vi.fn(() => false);
  const getCanvas = vi.fn(() => { throw new Error('render must not read canvas layout'); });
  const map = {
    terrain: { getDrawnElevationForLngLat: sample },
    getCenter: () => ({ lng: -180 }), getZoom: () => 12, isMoving: moving,
    getPixelRatio: () => 2, getCanvas, getTerrain: () => ({ source: 'mesh' }),
    on: events.set.bind(events), off: events.delete.bind(events),
    addLayer(value: CustomLayerInterface) { layer = value; layer.onAdd?.(map, gl as never); },
    getLayer: (id: string) => id === layer?.id ? layer : undefined,
    removeLayer() { layer?.onRemove?.(map, gl as never); layer = undefined; }
  } as unknown as MapLibre;
  let current: GlideFlight | null = flight;
  const remove = glideFlight(map, () => current, () => 85, lowM, lowPoint, pins);
  const draw = () => layer?.render(gl as never, { modelViewProjectionMatrix: new Float64Array(16) } as never);
  const load = (sourceId = 'mesh') => events.get('sourcedata')?.({ sourceId, tile: {} });
  return { map, gl, heights, events, sample, pins, moving, load, draw, remove, set: (next: GlideFlight | null) => { current = next; } };
}

it('uploads a below-minimum but verified track and drop once, using real sea level and the near world copy', () => {
  const { map, gl, events, sample, pins, load, draw, remove, set } = mount();
  expect(map.getLayer('glide-air')).toMatchObject({ renderingMode: '3d' });
  draw();
  load('weather');
  draw();
  expect(pins).not.toHaveBeenCalled();
  expect(sample).toHaveBeenCalledTimes(3);
  expect(gl.bufferData).toHaveBeenCalledOnce();
  const positions = gl.bufferData.mock.calls[0]![1] as Float32Array;
  expect([...positions].filter((_, i) => i % 3 === 2)).toEqual([110 * scale, 95 * scale, 80 * scale, 0]);
  expect(gl.drawArraysInstanced).toHaveBeenCalledTimes(2);
  expect(gl.uniform2f).toHaveBeenCalledWith(undefined, 800, 600);
  expect(gl.drawArraysInstanced.mock.calls[0]!.slice(1)).toEqual([0, 4, 3]);
  expect(gl.depthMask).toHaveBeenCalledWith(false);
  set(null);
  draw();
  expect(gl.drawArraysInstanced).toHaveBeenCalledTimes(2);
  remove();
  expect(events.size).toBe(0);
  for (const drop of [gl.deleteBuffer, gl.deleteProgram, gl.deleteVertexArray]) expect(drop).toHaveBeenCalledOnce();
});

it('withdraws the whole flight on absent, smoothed or interrupting DEM, and on an apparent reversal of the margin', () => {
  const { gl, heights, load, draw, moving, remove } = mount();
  draw();
  for (const m of [undefined, 0, 45, 95, 105]) {
    if (m === undefined) heights.delete(-180);
    else heights.set(-180, m);
    load();
    draw();
  }
  heights.set(-180, 90);
  heights.set(-179.999, -10);
  load();
  draw();
  expect(gl.drawArraysInstanced).toHaveBeenCalledOnce();
  heights.set(-179.999, 0);
  moving.mockReturnValue(true);
  load();
  draw();
  expect(gl.drawArraysInstanced).toHaveBeenCalledOnce();
  moving.mockReturnValue(false);
  draw();
  expect(gl.drawArraysInstanced).toHaveBeenCalledTimes(2);
  expect(gl.bufferData).toHaveBeenCalledOnce();
  remove();
});

it('returns flat on a failed program and cancels a stale failure on immediate teardown', async () => {
  const stale = mount(false);
  stale.remove();
  await Promise.resolve();
  expect(exitTerrain).not.toHaveBeenCalled();
  const live = mount(false);
  await Promise.resolve();
  expect(exitTerrain).toHaveBeenCalledExactlyOnceWith(live.map);
  live.remove();
  expect(live.gl.deleteProgram).toHaveBeenCalledOnce();
});

it('drops pending mounts across rapid toggles, Peek and disposal', async () => {
  const container = document.createElement('div');
  let raised = true, warming = true;
  const map = {
    getCanvasContainer: () => container, getCenter: () => ({ lng: 0 }), project: () => ({ x: 0, y: 0 }),
    getTerrain: () => warming ? { source: 'mesh', exaggeration: 0 } : raised ? { source: 'mesh' } : null,
    addLayer: vi.fn(), getLayer: (id: string) => id === 'glide-air', removeLayer: vi.fn()
  };
  const overlay = glideMap(map as never, vi.fn(), vi.fn(), vi.fn(), vi.fn());
  const origin = { lon: 0, lat: 0 };
  overlay.launch(origin);
  await vi.dynamicImportSettled();
  expect(map.addLayer).not.toHaveBeenCalled();
  warming = false;
  overlay.terrain();
  raised = false;
  overlay.terrain();
  raised = true;
  overlay.terrain();
  overlay.launch(null);
  await vi.dynamicImportSettled();
  expect(map.addLayer).not.toHaveBeenCalled();
  overlay.launch(origin);
  await vi.dynamicImportSettled();
  expect(map.addLayer).toHaveBeenCalledOnce();
  overlay.launch(null);
  expect(map.removeLayer).toHaveBeenCalledExactlyOnceWith('glide-air');
});

it('keeps the arrival badge beyond launch without a step as the pins converge', () => {
  const container = document.createElement('div');
  const map = {
    getCanvasContainer: () => container, getCenter: () => ({ lng: 0 }),
    project: ([x, y]: number[]) => ({ x, y }), getTerrain: () => null, getLayer: () => null
  };
  const overlay = glideMap(map as never, vi.fn(), vi.fn(), vi.fn(), vi.fn());
  overlay.launch({ lon: 0, lat: 0 });
  for (const lat of [-65, -63, -10, -9, 0, 9, 10, 63, 65]) {
    overlay.inspect({ lon: 0, lat }, null, 'metric', 'Out of reach', 0);
    const tip = container.querySelector<HTMLElement>('.glide-tip')!;
    const gap = parseFloat(tip.style.getPropertyValue('--gap'));
    expect(gap + Math.abs(lat)).toBe(Math.max(19, 9 + Math.abs(lat)));
    expect(tip.hasAttribute('data-blocked')).toBe(true);
  }
});

it('keeps modified mouse drags and two-finger starts available to the map over a pin', () => {
  const container = document.createElement('div');
  const map = {
    getCanvasContainer: () => container, getCenter: () => ({ lng: 0 }), project: () => ({ x: 0, y: 0 }),
    getTerrain: () => null, getLayer: () => null
  };
  const overlay = glideMap(map as never, vi.fn(), vi.fn(), vi.fn(), vi.fn());
  overlay.launch({ lon: 0, lat: 0 });
  const pin = container.querySelector<HTMLElement>('.glide-origin')!;
  pin.setPointerCapture = vi.fn();
  for (const extra of [{ button: 2 }, { ctrlKey: true }, { shiftKey: true }, { metaKey: true }, { isPrimary: false }]) {
    pin.dispatchEvent(new PointerEvent('pointerdown', { isPrimary: true, ...extra }));
    expect(overlay.editing()).toBe(false);
  }
  const start = vi.fn();
  container.addEventListener('touchstart', start);
  const touch = (count: number) => pin.dispatchEvent(Object.assign(new Event('touchstart', { bubbles: true }), { touches: Array(count) }));
  touch(1);
  expect(start).not.toHaveBeenCalled();
  touch(2);
  expect(start).toHaveBeenCalledOnce();
  pin.dispatchEvent(new PointerEvent('pointerdown', { isPrimary: true, pointerId: 1 }));
  expect(overlay.editing()).toBe(true);
  pin.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }));
  expect(overlay.editing()).toBe(false);
  overlay.launch(null);
});

it('derives CSS viewport size from gl.drawingBuffer / pixelRatio without reading canvas layout and skips zero-size buffers', () => {
  const { gl, draw, remove } = mount();
  draw();
  expect(gl.uniform2f).toHaveBeenLastCalledWith(undefined, 800, 600);
  expect(gl.drawArraysInstanced).toHaveBeenCalledOnce();
  gl.drawingBufferWidth = 0;
  draw();
  expect(gl.drawArraysInstanced).toHaveBeenCalledOnce();
  remove();
});
