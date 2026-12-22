// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import type { Map as MapLibre } from 'maplibre-gl';
import type { NumericReadout } from './lift-map-overlay';
import { installMapReadout } from './map-readout';

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

/** A map of two elements and its listeners, and the readout installed on it. */
function world() {
  const container = document.createElement('div'), canvas = document.createElement('div');
  container.append(canvas);
  document.body.append(container);
  const handlers = new Map<string, (event: unknown) => void>();
  const isMoving = vi.fn(() => false), unproject = vi.fn(() => ({ lat: 47, lng: 8 }));
  const map = { isMoving, unproject, getTerrain: () => ({ source: 'mesh' }), getContainer: () => container, getCanvasContainer: () => canvas, on: (type: string, handler: (event: unknown) => void) => handlers.set(type, handler), off: () => {} } as unknown as MapLibre;
  // Returns 0, so a later move paints again: the readout takes a pending frame's id as "one is owed".
  vi.stubGlobal('requestAnimationFrame', (paint: () => void) => { paint(); return 0; });
  const read = vi.fn(() => ({}) as NumericReadout);
  const readout = installMapReadout(map, { read, enabled: () => true, html: (_, lat) => lat === 46 ? 'value' : String(lat) });
  const move = (x = 10, lat = 46) => handlers.get('mousemove')!({ lngLat: { lat, lng: 7 }, point: { x, y: 10 } });
  const pointer = (pointerType: string) => canvas.dispatchEvent(Object.assign(new Event('pointermove'), { pointerType }));
  const tile = (sourceId: string) => handlers.get('sourcedata')!({ sourceId, tile: {} });
  return { chip: container.querySelector<HTMLElement>('.map-readout')!, move, pointer, isMoving, start: () => handlers.get('movestart')!(null), readout, tile, read, unproject };
}

function deferPaint() {
  const frames: (() => void)[] = [];
  vi.stubGlobal('requestAnimationFrame', (paint: () => void) => frames.push(paint));
  return () => { expect(frames).toHaveLength(1); frames.shift()!(); };
}

it('rechecks a stationary mouse once per frame as terrain arrives without hiding the reading', () => {
  const { chip, move, tile, read, unproject, readout } = world();
  move(17);
  tile('roads');
  expect(read).toHaveBeenCalledExactlyOnceWith(46, 7);
  const paint = deferPaint();
  tile('mesh');
  tile('mesh');
  expect(unproject).not.toHaveBeenCalled();
  expect(chip.hidden).toBe(false);
  paint();
  expect(unproject).toHaveBeenCalledExactlyOnceWith([17, 10]);
  expect(read).toHaveBeenLastCalledWith(47, 8);
  expect(chip.textContent).toBe('47');
  expect(chip.hidden).toBe(false);
  readout.refresh();
  paint();
  expect(unproject).toHaveBeenCalledOnce();
  expect(read).toHaveBeenLastCalledWith(47, 8);
});

it('drops a pending terrain pick when the mouse moves or the camera starts moving', () => {
  const { chip, move, tile, read, unproject, start } = world();
  move();
  const paint = deferPaint();
  tile('mesh');
  move(23, 45);
  paint();
  expect(read).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenLastCalledWith(45, 7);
  tile('mesh');
  start();
  paint();
  expect(chip.hidden).toBe(true);
  expect(read).toHaveBeenCalledTimes(2);
  expect(unproject).not.toHaveBeenCalled();
});

it('drops pointer positions captured mid-zoom before refreshing a replacement crop', () => {
  const t = world();
  t.move();
  t.isMoving.mockReturnValue(true);
  t.start();
  t.move();
  t.isMoving.mockReturnValue(false);
  t.readout.refresh();
  expect(t.chip.hidden).toBe(true);
  t.move();
  expect(t.chip.hidden).toBe(false);
});

it('measures itself once for words of the same length, and at every move near an edge', () => {
  const { chip, move } = world();
  let measured = 0;
  Object.defineProperty(chip, 'offsetWidth', { get: () => { measured++; return 80; } });
  // The map's size is read while layout is clean: never after the readout has written its words.
  const written = () => { throw new Error('layout read after a write'); };
  let clean = true;
  for (const side of ['clientWidth', 'clientHeight']) Object.defineProperty(chip.parentElement!, side, { get: () => clean ? 400 : written() });
  const html = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')!;
  Object.defineProperty(chip, 'innerHTML', { get() { return html.get!.call(this); }, set(value: string) { clean = false; html.set!.call(this, value); } });
  // Each move is its own frame: the browser has laid out again by the next one.
  const step = (x?: number) => { clean = true; move(x); };
  step(); step(); step();
  expect([measured, chip.innerHTML, chip.hidden, chip.style.transform]).toEqual([1, 'value', false, 'translate(24px, 24px)']);
  // Near the right edge the exact width places it, so every move measures.
  step(300); step(310);
  expect([measured, chip.style.transform]).toEqual([3, 'translate(216px, 24px)']);
  // It still fits inside the map on the right, but would run under the wind ladder.
  step(260);
  expect(chip.style.transform).toBe('translate(166px, 24px)');
});

it('reads under a mouse from the first move, and hides for a finger', () => {
  const { chip, move, pointer } = world();
  move();
  expect(chip.hidden).toBe(false);
  pointer('touch');
  expect(chip.hidden).toBe(true);
  move();
  expect(chip.hidden).toBe(true);
});

it('shows nothing on a touch screen until a mouse moves, so a tap that never reached the map leaves no value on it', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(hover: none)' }));
  const { chip, move, pointer } = world();
  move();
  expect(chip.hidden).toBe(true);
  pointer('mouse');
  move();
  expect(chip.hidden).toBe(false);
});
