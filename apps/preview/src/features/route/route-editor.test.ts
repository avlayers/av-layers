import { Window } from 'happy-dom';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Map } from 'maplibre-gl';
import { mockMap } from '~tests/route-map-fixture';
import { lonNear, mercY } from '../map/mercator';
import { createRouteEditor, windMarkPlacement } from './route-editor';

describe('windMarkPlacement', () => {
  it('puts the mark below an eastbound leg and right of a northbound one', () => {
    const east = windMarkPlacement({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }, 0);
    expect(east.textOffset[0]).toBeCloseTo(0);
    expect(east.textOffset[1]).toBeGreaterThan(0);
    expect(east.textAnchor).toBe('top');
    const north = windMarkPlacement({ lat: 0, lon: 0 }, { lat: 1, lon: 0 }, 0);
    expect(north.textOffset[0]).toBeGreaterThan(0);
    expect(north.textAnchor).toBe('left');
  });
  it('gives the arrow its offset in its own rotated frame', () => {
    // Pointing east (90°), a screen-down offset is the arrow's own −x.
    const { iconOffset } = windMarkPlacement({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }, 90);
    expect(iconOffset[0]).toBeCloseTo(22);
    expect(iconOffset[1]).toBeCloseTo(0);
  });
});

function mountedEditor(projection = {}) {
  const win = new Window(), root = win.document.createElement('div');
  win.document.body.appendChild(root);
  vi.stubGlobal('Node', win.Node);
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const route = vi.fn<(fc: GeoJSON.FeatureCollection) => void>(), reading = vi.fn();
  const map = {
    ...mockMap(root as unknown as HTMLElement),
    getCenter: () => ({ lng: 0 }),
    getSource: (id: string) => ({ setData: id === 'av-route' ? route : reading }),
    listImages: () => [],
    ...projection
  };
  const onEdit = vi.fn();
  const editor = createRouteEditor({
    map: map as unknown as Map, theme: 'stone', snap: () => null,
    onEdit, onPickup: vi.fn(), onForecast: vi.fn(), onFull: vi.fn(), onMapTap: vi.fn()
  });
  const pointer = (type: string, x: number, y: number) => root.dispatchEvent(new win.PointerEvent(type, {
    pointerType: 'mouse', bubbles: true, clientX: x, clientY: y
  }));
  onTestFinished(() => { editor.destroy(); vi.unstubAllGlobals(); return win.happyDOM.close(); });
  return {
    root, editor, onEdit, pointer, reading,
    render() { frames.shift()!(0); return route.mock.lastCall![0].features; }
  };
}

it.each([
  [46, 7, 47, 8.5, 7, 0],
  [77, 20, 79, 22, 21, 0],
  [46, 7, 47, 8.5, 7, 0.3],
  [60, 179, 61, -179, -179, 0.2],
  [60, -179, 61, 179, 179, 0.2]
])('hits the rendered insert handle on %i,%i to %i,%f near %i at pitch %f', (lat, lon, lat2, lon2, center, pitch) => {
  const points = [{ lat, lon }, { lat: lat2, lon: lon2 }];
  const project = ([lng, phi]: number[]) => {
    const y = (mercY(phi!) - mercY(lat)) * 50;
    const scale = 1000 / (1 + pitch * y);
    return { x: (lng! - center) * scale, y: y * scale };
  };
  const { editor, onEdit, pointer, render } = mountedEditor({ project, getCenter: () => ({ lng: center }) });
  editor.setPoints(points);
  const mid = render().find(feature => feature.properties?.kind === 'mid')!.geometry;
  if (mid.type !== 'Point') throw new Error('Missing handle');
  const [lng, phi] = mid.coordinates;
  const start = lonNear(lon, center);
  expect(lng).toBe((start + lonNear(lon2, start)) / 2);
  expect(mercY(phi!)).toBeCloseTo((mercY(lat) + mercY(lat2)) / 2, 12);
  const { x, y } = project(mid.coordinates);
  pointer('pointerdown', x, y);
  pointer('pointerup', x, y);
  expect(onEdit).toHaveBeenCalledWith([points[0], { lat: phi, lon: lonNear(lng!, 0) }, points[1]]);
});

it('restores a cancelled insert and avoids redundant empty reading updates', () => {
  const { editor, pointer, onEdit, reading, render } = mountedEditor();
  const points = [{ lat: 10, lon: 0 }, { lat: 10, lon: 20 }];
  editor.setPoints(points);
  const original = render();
  editor.setReading([]);
  expect(reading).not.toHaveBeenCalled();
  editor.setReading(original);
  pointer('pointerdown', 100, 100);
  expect(reading.mock.lastCall![0].features).toEqual([]);
  const late = original.slice(0, 1);
  editor.setReading(late);
  expect(reading.mock.lastCall![0].features).toEqual([]);
  pointer('pointercancel', 100, 100);
  expect(render()).toEqual(original);
  expect(reading.mock.lastCall![0].features).toEqual(late);
  expect(onEdit).not.toHaveBeenCalled();
  editor.setReading([]);
  editor.setReading([]);
  expect(reading).toHaveBeenCalledTimes(4);
});

it('ends an old handle gesture when history replaces it with a shorter route', () => {
  const { editor, pointer, onEdit, render, root } = mountedEditor();
  const short = [{ lat: 10, lon: 0 }, { lat: 10, lon: 10 }];
  editor.setPoints([...short, { lat: 10, lon: 20 }, { lat: 10, lon: 30 }]);
  pointer('pointerdown', 300, 100);
  pointer('pointermove', 310, 100);
  expect(root.style.cursor).toBe('grabbing');
  editor.setPoints(short);
  pointer('pointermove', 330, 100);
  pointer('pointerup', 330, 100);
  expect(root.style.cursor).toBe('');
  expect(render().filter(feature => feature.properties?.kind === 'tp')).toHaveLength(2);
  expect(onEdit).not.toHaveBeenCalled();
});

it('starts a new ink path after cancelling a stroke', () => {
  const { root, editor, pointer, onEdit } = mountedEditor();
  editor.draw(true);
  pointer('pointerdown', 10, 20);
  pointer('pointermove', 70, 40);
  pointer('pointercancel', 70, 40);
  pointer('pointerdown', 80, 60);
  pointer('pointermove', 80, 160);
  pointer('pointermove', 140, 160);
  expect(root.querySelector('.route-draw path')?.getAttribute('d')).toBe('M80.0,60.0L80.0,160.0L140.0,160.0');
  pointer('pointerup', 140, 160);
  expect(onEdit).toHaveBeenCalledWith([{ lat: 6, lon: 8 }, { lat: 16, lon: 8 }, { lat: 16, lon: 14 }]);
});

it('normalizes raw light theme to slate dark-chrome colours when satelliteActive is true in update()', () => {
  const win = new Window(), root = win.document.createElement('div');
  win.document.body.appendChild(root);
  vi.stubGlobal('Node', win.Node);
  vi.stubGlobal('matchMedia', win.matchMedia.bind(win));
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const sources = new Set<string>(), layers = new globalThis.Map<string, { paint?: Record<string, unknown> }>();
  const map = {
    ...mockMap(root as unknown as HTMLElement),
    getCenter: () => ({ lat: 45, lng: 8 }),
    getLayersOrder: () => ['terrain-relief'],
    getSource: (id: string) => sources.has(id) ? { setData: vi.fn() } : undefined,
    addSource: (id: string) => { sources.add(id); },
    removeSource: (id: string) => { sources.delete(id); },
    getLayer: (id: string) => layers.get(id),
    addLayer: (spec: { id: string; paint?: Record<string, unknown> }) => { layers.set(spec.id, spec); },
    removeLayer: (id: string) => { layers.delete(id); },
    listImages: () => []
  };
  const editor = createRouteEditor({
    map: map as unknown as Map, theme: 'stone', snap: () => null,
    onEdit: vi.fn(), onPickup: vi.fn(), onForecast: vi.fn(), onFull: vi.fn(), onMapTap: vi.fn()
  });
  onTestFinished(() => { editor.destroy(); vi.unstubAllGlobals(); return win.happyDOM.close(); });
  expect(layers.get('av-route-line')?.paint?.['line-color']).toBe('#16324f');
  editor.update({ theme: 'stone', satelliteActive: true, units: 'metric' } as never);
  expect(layers.get('av-route-line')?.paint?.['line-color']).toBe('#f8fafc');
  expect(layers.get('av-route-casing')?.paint?.['line-color']).toBe('#0b1b28');
  editor.update({ theme: 'stone', satelliteActive: false, units: 'metric' } as never);
  expect(layers.get('av-route-line')?.paint?.['line-color']).toBe('#16324f');
  expect(layers.get('av-route-casing')?.paint?.['line-color']).toBe('#ffffff');
});

it('caches bubble and viewport dimensions across map moves and refreshes on resize or bubble rebuild', () => {
  const win = new Window(), root = win.document.createElement('div');
  win.document.body.appendChild(root);
  vi.stubGlobal('Node', win.Node);
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  vi.stubGlobal('cancelAnimationFrame', vi.fn());

  let viewportW = 800, viewportH = 600, clientReads = 0, bubbleReads = 0, panX = 0, bubbleW = 0, bubbleH = 0;
  Object.defineProperties(root, {
    clientWidth: { configurable: true, get: () => { clientReads++; return viewportW; } },
    clientHeight: { configurable: true, get: () => { clientReads++; return viewportH; } }
  });
  const protoOffsetW = Object.getOwnPropertyDescriptor(win.HTMLElement.prototype, 'offsetWidth');
  const protoOffsetH = Object.getOwnPropertyDescriptor(win.HTMLElement.prototype, 'offsetHeight');
  Object.defineProperties(win.HTMLElement.prototype, {
    offsetWidth: { configurable: true, get() { if ((this as HTMLElement).className === 'route-bubble') { bubbleReads++; return bubbleW; } return protoOffsetW?.get?.call(this) ?? 0; } },
    offsetHeight: { configurable: true, get() { if ((this as HTMLElement).className === 'route-bubble') { bubbleReads++; return bubbleH; } return protoOffsetH?.get?.call(this) ?? 0; } }
  });

  const handlers = new globalThis.Map<string, Set<() => void>>();
  const map = {
    ...mockMap(root as unknown as HTMLElement),
    on(event: string, fn: () => void) { (handlers.get(event) ?? handlers.set(event, new Set()).get(event)!).add(fn); },
    off(event: string, fn: () => void) { handlers.get(event)?.delete(fn); },
    project: ([lon, lat]: [number, number]) => ({ x: lon * 10 + panX, y: lat * 10 })
  };
  const emit = (event: string) => { for (const fn of handlers.get(event) ?? []) fn(); };

  const editor = createRouteEditor({
    map: map as unknown as Map, theme: 'stone', snap: () => null,
    onEdit: vi.fn(), onPickup: vi.fn(), onForecast: vi.fn(), onFull: vi.fn(), onMapTap: vi.fn()
  });
  onTestFinished(() => {
    editor.destroy();
    if (protoOffsetW) Object.defineProperty(win.HTMLElement.prototype, 'offsetWidth', protoOffsetW);
    if (protoOffsetH) Object.defineProperty(win.HTMLElement.prototype, 'offsetHeight', protoOffsetH);
    vi.unstubAllGlobals();
    return win.happyDOM.close();
  });

  // Initial 0x0 measurement must not be cached permanently; once layout settles, dimensions are cached.
  editor.setPoints([{ lat: 20, lon: 20 }, { lat: 30, lon: 30 }]);
  editor.select(0);
  const bubble = root.querySelector('.route-bubble') as unknown as HTMLElement;
  expect(bubble).not.toBeNull();
  expect(bubbleReads).toBe(2); // read 0x0, not cached
  expect(clientReads).toBe(2); // clientWidth + clientHeight cached
  bubbleW = 120;
  bubbleH = 36;
  emit('move');
  expect(bubbleReads).toBe(4); // re-measured non-zero and now cached
  expect(bubble.style.transform).toBe('translate(200px, 178px) translate(-50%, -100%)');

  // Repeated map moves must perform zero DOM layout reads.
  panX = 50;
  emit('move');
  panX = 100;
  emit('move');
  panX = 900; // off-screen
  emit('move');
  expect(bubble.style.visibility).toBe('hidden');
  panX = 0; // back on-screen
  emit('move');
  expect(bubble.style.visibility).toBe('');
  expect(clientReads).toBe(2);
  expect(bubbleReads).toBe(4);

  // Resize invalidates viewport cache and repositions with new dimensions.
  viewportW = 300;
  viewportH = 400;
  panX = 100; // x=300 is now out of bounds for width=300
  emit('resize');
  expect(clientReads).toBe(4);
  expect(bubbleReads).toBe(4);
  expect(bubble.style.visibility).toBe('hidden');

  // Selecting another turnpoint rebuilds and measures the new bubble once.
  panX = -100;
  editor.select(1);
  expect(bubbleReads).toBe(6);
  expect(clientReads).toBe(4);
});

it('caches container bounding rect across drag pointermoves', () => {
  const { root, editor, pointer } = mountedEditor();
  editor.setPoints([{ lat: 10, lon: 10 }, { lat: 10, lon: 20 }]);
  const rectSpy = vi.spyOn(root, 'getBoundingClientRect');
  pointer('pointerdown', 100, 100);
  expect(rectSpy).toHaveBeenCalledTimes(1);
  pointer('pointermove', 120, 100);
  pointer('pointermove', 140, 110);
  pointer('pointermove', 160, 120);
  expect(rectSpy).toHaveBeenCalledTimes(1);
  pointer('pointerup', 160, 120);
});

it('caches container rect across draw strokes, refreshes on mid-stroke resize, and clears on cancel', () => {
  const win = new Window(), root = win.document.createElement('div');
  win.document.body.appendChild(root);
  vi.stubGlobal('Node', win.Node);
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  vi.stubGlobal('cancelAnimationFrame', vi.fn());

  const handlers = new globalThis.Map<string, Set<() => void>>();
  let left = 10, top = 20, rectReads = 0;
  root.getBoundingClientRect = () => {
    rectReads++;
    return new win.DOMRect(left, top, 500, 500);
  };
  const map = {
    ...mockMap(root as unknown as HTMLElement),
    on(event: string, fn: () => void) { (handlers.get(event) ?? handlers.set(event, new Set()).get(event)!).add(fn); },
    off(event: string, fn: () => void) { handlers.get(event)?.delete(fn); }
  };
  const onEdit = vi.fn();
  const editor = createRouteEditor({
    map: map as unknown as Map, theme: 'stone', snap: () => null,
    onEdit, onPickup: vi.fn(), onForecast: vi.fn(), onFull: vi.fn(), onMapTap: vi.fn()
  });
  const pointer = (type: string, x: number, y: number) => root.dispatchEvent(new win.PointerEvent(type, {
    pointerType: 'mouse', bubbles: true, clientX: x, clientY: y
  }));
  const emit = (event: string) => { for (const fn of handlers.get(event) ?? []) fn(); };
  onTestFinished(() => { editor.destroy(); vi.unstubAllGlobals(); return win.happyDOM.close(); });

  editor.draw(true);
  // Start stroke: reads rect once and caches across moves.
  pointer('pointerdown', 20, 30);
  pointer('pointermove', 60, 70);
  pointer('pointermove', 110, 70);
  expect(rectReads).toBe(1);
  expect(root.querySelector('.route-draw path')?.getAttribute('d')).toBe('M10.0,10.0L50.0,50.0L100.0,50.0');

  // Mid-stroke resize invalidates drawBox; next move refreshes once using the new offset.
  left = 30;
  top = 40;
  emit('resize');
  pointer('pointermove', 150, 140);
  pointer('pointermove', 200, 140);
  expect(rectReads).toBe(2);
  expect(root.querySelector('.route-draw path')?.getAttribute('d')).toBe('M10.0,10.0L50.0,50.0L100.0,50.0L120.0,100.0L170.0,100.0');

  // pointercancel clears drawBox so a subsequent stroke reads fresh bounds.
  pointer('pointercancel', 200, 140);
  left = 5;
  top = 5;
  pointer('pointerdown', 25, 25);
  pointer('pointermove', 125, 25);
  expect(rectReads).toBe(3);
  expect(root.querySelector('.route-draw path')?.getAttribute('d')).toBe('M20.0,20.0L120.0,20.0');
  pointer('pointerup', 125, 25);
  expect(onEdit).toHaveBeenCalledWith([{ lat: 2, lon: 2 }, { lat: 2, lon: 12 }]);
});
