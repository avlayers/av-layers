// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import type { Map as MapLibre } from 'maplibre-gl';
import type { NumericReadout } from './lift-map-overlay';
import { installMapReadout, type MapReading } from './map-readout';

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

/** A map of two elements and its listeners, and the readout installed on it. `held` is where the map draws the last picked ground. */
function world() {
  const container = document.createElement('div'), canvas = document.createElement('canvas');
  container.append(canvas);
  document.body.append(container);
  const handlers = new Map<string, (event: unknown) => void>();
  const held = { x: 0, y: 10 };
  const isMoving = vi.fn(() => false), unproject = vi.fn<() => { lat: number; lng: number } | undefined>(() => ({ lat: 47, lng: 8 })), project = vi.fn(() => ({ ...held }));
  const map = { isMoving, unproject, project, getTerrain: () => ({ source: 'mesh' }), getContainer: () => container, getCanvasContainer: () => canvas, getCanvas: () => canvas, on: (type: string, handler: (event: unknown) => void) => handlers.set(type, handler), off: () => {} } as unknown as MapLibre;
  // Returns 0, so a later move paints again: the readout takes a pending frame's id as "one is owed".
  vi.stubGlobal('requestAnimationFrame', (paint: () => void) => { paint(); return 0; });
  const read = vi.fn<() => NumericReadout | null>(() => ({}) as NumericReadout);
  let html = (reading: MapReading | null, lat: number) => !reading ? '' : lat === 46 ? 'value' : String(lat);
  const readout = installMapReadout(map, { read, enabled: () => true, html: (reading, lat) => html(reading, lat) });
  // A mouse move carries the ground under it along, as a drag does.
  const move = (x = 10, lat = 46) => { held.x = x; handlers.get('mousemove')!({ lngLat: { lat, lng: 7 }, point: { x, y: 10 } }); };
  const pointer = (pointerType: string, buttons = 0) => canvas.dispatchEvent(Object.assign(new Event('pointermove'), { pointerType, buttons, offsetX: held.x, offsetY: held.y }));
  const tile = (sourceId: string) => handlers.get('sourcedata')!({ sourceId, tile: {} });
  const emit = (type: string) => handlers.get(type)!({});
  const markup = (next: typeof html) => { html = next; };
  return { chip: container.querySelector<HTMLElement>('.map-readout')!, move, pointer, isMoving, emit, readout, tile, read, unproject, project, held, markup };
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

it('tracks the mouse through a drag and release when MapLibre suppresses mousemove', () => {
  const { chip, move, pointer, emit, isMoving, held, unproject } = world();
  Object.defineProperties(chip.parentElement!, { clientWidth: { value: 400 }, clientHeight: { value: 400 } });
  move(17);
  isMoving.mockReturnValue(true);
  held.x = 140;
  held.y = 80;
  pointer('mouse', 1);
  emit('move');
  expect(chip.style.transform).toBe('translate(154px, 94px)');
  expect(unproject).not.toHaveBeenCalled();
  isMoving.mockReturnValue(false);
  emit('moveend');
  expect(unproject).toHaveBeenCalledExactlyOnceWith([140, 80]);
});

it('keeps reading under a still mouse while the camera moves, picking the ground again only when the camera carries it away', () => {
  const { chip, move, emit, isMoving, read, unproject, held } = world();
  move(17);
  isMoving.mockReturnValue(true);
  // A drag or a wheel zoom keeps the ground under the mouse: no new pick, same point, still shown.
  emit('move');
  expect([chip.hidden, unproject.mock.calls.length, read.mock.lastCall]).toEqual([false, 0, [46, 7]]);
  // A keyboard pan slides other ground under it.
  held.x = 40;
  emit('move');
  expect(unproject).toHaveBeenCalledExactlyOnceWith([17, 10]);
  expect([chip.hidden, chip.textContent]).toEqual([false, '47']);
  // A mouse move mid-drag keeps the last pick where the camera carried it along.
  move(30, 45);
  expect([unproject.mock.calls.length, read.mock.lastCall]).toEqual([1, [47, 8]]);
  // The camera stops: one fresh pick where its last frame drew.
  isMoving.mockReturnValue(false);
  emit('moveend');
  expect(unproject).toHaveBeenCalledTimes(2);
  expect(unproject).toHaveBeenLastCalledWith([30, 10]);
});

it('shows the wind without a Field reading, and hides when there is neither or no ground under the mouse', () => {
  const { chip, move, read, markup, unproject, emit } = world();
  read.mockReturnValue(null);
  markup(reading => reading ? 'field' : 'wind');
  move();
  expect([chip.hidden, chip.textContent]).toEqual([false, 'wind']);
  markup(() => '');
  move();
  expect(chip.hidden).toBe(true);
  // Above the horizon of a tilted map.
  markup(() => 'wind');
  move();
  unproject.mockReturnValue(undefined);
  emit('moveend');
  expect(chip.hidden).toBe(true);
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

it('reads no layout while the camera moves, and measures what changed on the next still frame', () => {
  const { chip, move, emit, isMoving, read, held } = world();
  let measured = 0, sized = 0;
  Object.defineProperty(chip, 'offsetWidth', { get: () => { measured++; return 80; } });
  Object.defineProperty(chip.parentElement!, 'clientWidth', { get: () => { sized++; return 400; } });
  move();
  expect([measured, sized]).toEqual([1, 1]);
  isMoving.mockReturnValue(true);
  read.mockReturnValue({ value: 1 } as NumericReadout);
  // Longer words under the mouse mid-pan: written, not measured.
  held.x = 90;
  emit('move');
  expect([chip.textContent, measured, sized]).toEqual(['47', 1, 1]);
  isMoving.mockReturnValue(false);
  emit('moveend');
  expect([measured, sized]).toEqual([2, 1]);
  // A resized map is read again once.
  emit('resize');
  expect(sized).toBe(2);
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
