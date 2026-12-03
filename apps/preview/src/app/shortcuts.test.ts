import { afterEach, expect, it, vi } from 'vitest';
import { installShortcuts } from './shortcuts';
import type { PreviewCommands } from './preview-commands';
import type { PreviewStore } from '../stores/app-store';

afterEach(() => { vi.unstubAllGlobals(); });

it('opens the point forecast at the map center with F or the button, and Escape on the card returns focus', () => {
  class Element extends EventTarget {
    id = ''; isConnected = true; focus = vi.fn(); children: Element[] = [];
    matches() { return false; }
    contains(node: unknown): boolean { return node === this || this.children.some(child => child.contains(node)); }
  }
  const opener = new Element(), body = new Element(), control = new Element(), button = Object.assign(new Element(), { id: 'forecast-here' });
  body.children.push(control);
  const doc = Object.assign(new EventTarget(), { activeElement: opener as Element });
  vi.stubGlobal('HTMLElement', Element);
  vi.stubGlobal('Node', Element);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', new EventTarget());
  let open = false;
  const commands = { forecastAtCenter: vi.fn(() => { open = true; doc.activeElement = body; }) } as unknown as PreviewCommands;
  const controller = new AbortController();
  const search = Object.assign(new Element(), { click: vi.fn() });
  const root = Object.assign(new EventTarget(), { querySelector: (selector: string) => selector === '#point-body' ? body : selector === '#site-search-open' ? search : null });
  installShortcuts({
    root: root as unknown as HTMLElement, signal: controller.signal,
    store: { view: { intent: { value: {} }, wind: { value: { supported: false } } } } as unknown as PreviewStore, commands,
    popovers: { closeTop: () => false, pressOutside: () => false },
    point: { isOpen: () => open, back: () => { open = false; } },
    stepFrame: () => false
  });
  const key = (value: string, target: unknown = doc.activeElement, repeat = false) => {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key: value, code: '', repeat });
    Object.defineProperty(event, 'target', { value: target });
    doc.dispatchEvent(event);
    return event;
  };
  expect(key('/').defaultPrevented).toBe(true);
  expect(search.click).toHaveBeenCalledOnce();
  expect(key('f').defaultPrevented).toBe(true);
  key('f', body, true);
  expect(commands.forecastAtCenter).toHaveBeenCalledOnce();
  expect(open).toBe(true);
  key('Escape', control);
  expect(open).toBe(true);
  key('Escape', body);
  expect(open).toBe(false);
  expect(opener.focus).toHaveBeenCalledOnce();

  const click = new Event('click');
  Object.defineProperty(click, 'target', { value: button });
  doc.dispatchEvent(click);
  commands.forecastAtCenter(); key('Escape', body);
  expect(button.focus).toHaveBeenCalledOnce();
  controller.abort();
});

it('toggles fields, layers and settings by key, also from a focused button, and says why a key cannot act', () => {
  class Element extends EventTarget {
    id = ''; isConnected = true; focus = vi.fn(); tag = 'div';
    matches(selector: string) { return selector === 'button, summary' ? this.tag === 'button' || this.tag === 'summary' : selector.split(',').includes(this.tag); }
    contains() { return false; }
  }
  const doc = Object.assign(new EventTarget(), { activeElement: null as Element | null });
  vi.stubGlobal('HTMLElement', Element);
  vi.stubGlobal('Node', Element);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', new EventTarget());
  const intent = { customLayer: null as string | null, reference: 'agl', units: 'metric', opacity: 0.5, ascentOnly: false, peeking: false, theme: 'stone' };
  const layers = [{ id: 'lift' }, { id: 'thermal-velocity' }];
  const commands = {
    selectLayer: vi.fn(), toggleWeatherLayer: vi.fn(), selectReference: vi.fn(), setAscentOnly: vi.fn(), setUnits: vi.fn(), setOpacity: vi.fn(), setPeeking: vi.fn(), setTheme: vi.fn()
  };
  const hint = vi.fn(), zoomIn = vi.fn(), zoomOut = vi.fn();
  let singleKeys = true;
  const linesButton = Object.assign(new Element(), { id: 'toggle-convergence-lines', title: '', getAttribute: (name: string) => name === 'aria-disabled' ? linesOff : null });
  let linesOff: string | null = null;
  const root = Object.assign(new EventTarget(), { querySelector: (selector: string) => selector === '#toggle-convergence-lines' ? linesButton : null });
  const controller = new AbortController();
  installShortcuts({
    root: root as unknown as HTMLElement, signal: controller.signal,
    store: { view: { intent: { value: intent }, forecast: { value: { layers } }, wind: { value: { supported: true } } } } as unknown as PreviewStore,
    commands: commands as unknown as PreviewCommands,
    popovers: { closeTop: () => false, pressOutside: () => false },
    point: { isOpen: () => false, back() {} },
    stepFrame: () => true, stepDay: vi.fn(() => true), hint, singleKeys: () => singleKeys,
    zoom: { in: zoomIn, out: zoomOut, owns: target => (target as unknown) === canvas }
  });
  const key = (value: string, options: { target?: Element; code?: string; shiftKey?: boolean; altGr?: boolean } = {}) => {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key: value, code: options.code ?? '', repeat: false, shiftKey: !!options.shiftKey, altKey: !!options.altGr, ctrlKey: !!options.altGr, metaKey: false });
    Object.defineProperty(event, 'target', { value: options.target ?? new Element() });
    doc.dispatchEvent(event);
    return event;
  };
  const button = Object.assign(new Element(), { tag: 'button' }), input = Object.assign(new Element(), { tag: 'input' });
  const canvas = new Element();
  // + and − zoom from anywhere but the map canvas, which zooms itself; = is + without Shift.
  key('+'); key('='); key('-', { target: button });
  expect([zoomIn.mock.calls.length, zoomOut.mock.calls.length]).toEqual([2, 1]);
  expect(key('+', { target: canvas }).defaultPrevented).toBe(false);
  expect(zoomIn).toHaveBeenCalledTimes(2);

  key('l'); key('T', { target: button });
  expect(commands.selectLayer.mock.calls).toEqual([['lift'], ['thermal-velocity']]);
  // This model has no Convergence: the key says so and changes nothing.
  key('c');
  expect(commands.selectLayer).toHaveBeenCalledTimes(2);
  expect(hint).toHaveBeenLastCalledWith('This model has no Convergence');
  key('n'); key('o'); key('r'); key('h');
  expect(commands.toggleWeatherLayer.mock.calls).toEqual([['convergenceLines'], ['clouds'], ['rain'], ['lift']]);
  // Off on this build: N says why, as the switch's title does.
  linesOff = 'true'; linesButton.title = 'This model has no convergence lines';
  key('n');
  expect(hint).toHaveBeenLastCalledWith('This model has no convergence lines');
  expect(commands.toggleWeatherLayer).toHaveBeenCalledTimes(4);
  linesOff = null;
  key('a'); key('u'); key('.');
  expect(commands.selectReference).toHaveBeenCalledWith('msl');
  expect(commands.setUnits).toHaveBeenCalledWith('imperial');
  expect(commands.setOpacity).toHaveBeenCalledWith(0.6);
  key('s');
  expect(commands.setAscentOnly).not.toHaveBeenCalled();
  expect(hint).toHaveBeenLastCalledWith('Ascent only applies to the Convergence field');
  // A non-Latin layout reaches letters by key position.
  key('д', { code: 'KeyL' });
  expect(commands.selectLayer).toHaveBeenLastCalledWith('lift');
  // AltGr letters (Polish ą) type a character, never a shortcut.
  key('ą', { code: 'KeyA', altGr: true });
  expect(commands.selectReference).toHaveBeenCalledTimes(1);
  // Typing, and Space on a button, belong to the control.
  key('r', { target: input });
  expect(commands.toggleWeatherLayer).toHaveBeenCalledTimes(4);
  expect(key(' ', { target: button, code: 'Space' }).defaultPrevented).toBe(false);
  // Shift+arrows belong to the map; Page Down steps a day.
  expect(key('ArrowRight', { shiftKey: true }).defaultPrevented).toBe(false);
  expect(key('PageDown').defaultPrevented).toBe(true);
  // Single keys off: letters do nothing, Page Up still works.
  singleKeys = false;
  key('o');
  expect(commands.toggleWeatherLayer).toHaveBeenCalledTimes(4);
  expect(key('PageUp').defaultPrevented).toBe(true);
  controller.abort();
});
