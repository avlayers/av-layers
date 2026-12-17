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
  const map = { getContainer: () => container, getCanvasContainer: () => canvas, on: (type: string, handler: (event: unknown) => void) => handlers.set(type, handler), off: () => {} } as unknown as MapLibre;
  vi.stubGlobal('requestAnimationFrame', (paint: () => void) => { paint(); return 1; });
  installMapReadout(map, { read: () => ({}) as NumericReadout, enabled: () => true, html: () => 'value' });
  const move = () => handlers.get('mousemove')!({ lngLat: { lat: 46, lng: 7 }, point: { x: 10, y: 10 } });
  const pointer = (pointerType: string) => canvas.dispatchEvent(Object.assign(new Event('pointermove'), { pointerType }));
  return { chip: container.querySelector<HTMLElement>('.map-readout')!, move, pointer };
}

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
