import { afterEach, expect, it, vi } from 'vitest';
import { installNorthCompass, northState } from './north-compass';

afterEach(() => { vi.unstubAllGlobals(); });

it('shows while rotated or tilted, pointing the needle at north', () => {
  expect(northState(0, 0).shown).toBe(false);
  expect(northState(0.01, 0.01).shown).toBe(false);
  expect(northState(-30, 0)).toEqual({ shown: true, turn: 30 });
  expect(northState(170, 0).turn).toBe(-170);
  expect(northState(0, 40).shown).toBe(true);
});

function setup({ bearing = 0, pitch = 0, keyboard = true, search = null as { disabled: boolean; focus: () => void } | null } = {}) {
  const handlers = new Map<string, () => void>(), camera = { bearing, pitch };
  const canvas = { focus: vi.fn() };
  const map = {
    on: (event: string, handler: () => void) => { handlers.set(event, handler); },
    off: (event: string) => { handlers.delete(event); },
    getBearing: () => camera.bearing, getPitch: () => camera.pitch, getCanvas: () => canvas,
    easeTo: vi.fn((to: { bearing: number; pitch: number }) => { Object.assign(camera, to); handlers.get('rotate')?.(); })
  };
  const attrs = new Set<string>(), style = new Map<string, string>();
  let click = () => {};
  const button = {
    querySelector: () => ({ style: { set transform(value: string) { style.set('transform', value); } } }),
    matches: () => keyboard,
    hasAttribute: (name: string) => attrs.has(name),
    toggleAttribute: (name: string, on: boolean) => { if (on) attrs.add(name); else attrs.delete(name); },
    addEventListener: (_: string, handler: () => void) => { click = handler; },
    removeEventListener: () => { click = () => {}; }
  };
  vi.stubGlobal('document', { querySelector: () => search });
  const controller = new AbortController();
  installNorthCompass(map as never, button as never, controller.signal);
  return { map, camera, attrs, style, handlers, canvas, controller, click: () => click(), fire: (event: string) => handlers.get(event)?.() };
}

it('appears on a rotation and a press eases to north up and flat, where it hides', () => {
  const c = setup();
  expect(c.attrs.has('data-shown')).toBe(false);
  c.camera.bearing = 45; c.fire('rotate');
  expect(c.attrs.has('data-shown')).toBe(true);
  expect(c.style.get('transform')).toBe('rotate(-45deg)');
  c.click();
  expect(c.map.easeTo).toHaveBeenCalledWith({ bearing: 0, pitch: 0 });
  expect(c.attrs.has('data-shown')).toBe(false);
  expect(c.canvas.focus).toHaveBeenCalledOnce();
});

it('hands keyboard focus to the search button as it hides, and leaves a pointer press alone', () => {
  const search = { disabled: false, focus: vi.fn() };
  const keyed = setup({ bearing: 10, search });
  keyed.click();
  expect(search.focus).toHaveBeenCalledOnce();
  expect(keyed.canvas.focus).not.toHaveBeenCalled();
  const pointed = setup({ bearing: 10, keyboard: false, search });
  pointed.click();
  expect(search.focus).toHaveBeenCalledOnce();
  expect(pointed.canvas.focus).not.toHaveBeenCalled();
});

it('reads a camera already turned at install, shows for tilt alone, and lets go on abort', () => {
  const turned = setup({ bearing: 20 });
  expect(turned.attrs.has('data-shown')).toBe(true);
  turned.controller.abort();
  const tilted = setup({ pitch: 30 });
  expect(tilted.attrs.has('data-shown')).toBe(true);
  tilted.controller.abort();
  expect(tilted.handlers.size).toBe(0);
});
