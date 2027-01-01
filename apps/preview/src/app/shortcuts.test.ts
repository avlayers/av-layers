import { Window } from 'happy-dom';
import { expect, it, vi } from 'vitest';
import { installShortcuts } from './shortcuts';
import type { PreviewCommands } from './preview-commands';
import type { PreviewStore } from '../stores/app-store';

const release = vi.hoisted(() => ({ tag: '', sat: '', online: true }));
vi.mock('../features/airspace/airspace-release', () => ({ get AIRSPACE_TAG() { return release.tag; } }));
vi.mock('../platform/network', () => ({ online: { peek: () => release.online } }));
vi.mock('../features/map/basemap', async importOriginal => {
  const actual = await importOriginal<typeof import('../features/map/basemap')>();
  return { ...actual, get SATELLITE_TILES() { return release.sat; } };
});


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
  let open = false, full = false;
  const commands = { forecastAtCenter: vi.fn(() => { open = true; doc.activeElement = body; }) } as unknown as PreviewCommands;
  const controller = new AbortController();
  const search = Object.assign(new Element(), { click: vi.fn() });
  const root = Object.assign(new EventTarget(), { querySelector: (selector: string) => selector === '#point-body' ? body : selector === '#site-search-open' ? search : null });
  installShortcuts({
    root: root as unknown as HTMLElement, signal: controller.signal,
    store: { view: { intent: { value: {} }, wind: { value: { supported: false } } } } as unknown as PreviewStore, commands,
    popovers: { closeTop: () => false, pressOutside: () => false, open: [] },
    point: { isOpen: () => open, back: () => { if (full) full = false; else open = false; }, isFull: () => full },
    stepFrame: () => false,
    route: { escape: () => false, key: event => event.key === 'Delete' }
  });
  const key = (value: string, target: unknown = doc.activeElement, repeat = false) => {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key: value, code: '', repeat });
    Object.defineProperty(event, 'target', { value: target });
    doc.dispatchEvent(event);
    return event;
  };
  // The open route planner takes its own keys.
  expect(key('Delete').defaultPrevented).toBe(true);
  expect(key('Backspace').defaultPrevented).toBe(false);
  expect(key('/').defaultPrevented).toBe(true);
  expect(search.click).toHaveBeenCalledOnce();
  expect(key('f').defaultPrevented).toBe(true);
  key('f', body, true);
  expect(commands.forecastAtCenter).toHaveBeenCalledOnce();
  expect(open).toBe(true);
  key('Escape', control);
  expect(open).toBe(true);
  // A full-screen Windgram steps back from its own controls too.
  full = true;
  key('Escape', control);
  expect([open, full]).toEqual([true, false]);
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
  const intent = { customLayer: null as string | null, requestedLayer: null as string | null, reference: 'agl', units: { system: 'metric' as const }, opacity: 0.5, ascentOnly: false, airspaceVisible: false, satelliteVisible: false, peeking: false, theme: 'stone' };
  const layers = [{ id: 'lift' }, { id: 'thermal-velocity' }];
  const commands = {
    selectLayer: vi.fn(), toggleWeatherLayer: vi.fn(), selectReference: vi.fn(), setAscentOnly: vi.fn(), setAirspace: vi.fn(), setSatellite: vi.fn(), setUnits: vi.fn(), setOpacity: vi.fn(), setPeeking: vi.fn(), setTheme: vi.fn()
  };
  const hint = vi.fn(), zoomIn = vi.fn(), zoomOut = vi.fn();
  let singleKeys = true;
  const root = Object.assign(new EventTarget(), { querySelector: () => null });
  const controller = new AbortController();
  installShortcuts({
    root: root as unknown as HTMLElement, signal: controller.signal,
    store: { view: { intent: { value: intent }, forecast: { value: { layers } }, wind: { value: { supported: true } } } } as unknown as PreviewStore,
    commands: commands as unknown as PreviewCommands,
    popovers: { closeTop: () => false, pressOutside: () => false, open: [] },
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

  // Z works where this build has an airspace release.
  release.tag = '';
  expect(key('z').defaultPrevented).toBe(false);
  release.tag = 'airspace-2026-12-14-1';
  expect(key('z').defaultPrevented).toBe(true);
  expect(commands.setAirspace.mock.calls).toEqual([[true]]);
  // E works where satellite imagery is configured, and hints when pressed offline.
  release.sat = '';
  expect(key('e').defaultPrevented).toBe(false);
  release.sat = '/tiles/v1/satellite/{z}/{x}/{y}';
  expect(key('e').defaultPrevented).toBe(true);
  expect(commands.setSatellite.mock.calls).toEqual([[true]]);
  release.online = false;
  key('e');
  expect(hint).toHaveBeenCalledWith('Offline: satellite unavailable');
  release.online = true;
  key('l'); key('T', { target: button });
  expect(commands.selectLayer.mock.calls).toEqual([['lift'], ['thermal-velocity']]);
  // The model in view has no Convergence: the key still chooses it, for wherever the map goes next.
  key('c');
  expect(commands.selectLayer).toHaveBeenLastCalledWith('bl-convergence');
  key('n'); key('o'); key('r'); key('h');
  expect(commands.toggleWeatherLayer.mock.calls).toEqual([['convergenceLines'], ['clouds'], ['rain'], ['lift']]);
  key('a'); key('u'); key('.');
  expect(commands.selectReference).toHaveBeenCalledWith('msl');
  expect(commands.setUnits).toHaveBeenCalledWith({ system: 'imperial' });
  expect(commands.setOpacity).toHaveBeenCalledWith(0.6);
  // Ascent only holds for every Field, so S switches it from any of them.
  key('s');
  expect(commands.setAscentOnly).toHaveBeenLastCalledWith(true);
  // Convergence chosen but drawn as Lift here: A follows the Lift that draws.
  Object.assign(intent, { requestedLayer: 'bl-convergence' });
  key('a');
  expect(commands.selectReference).toHaveBeenCalledTimes(2);
  // Non-Lift Field (Stars or Cloud base): A hints when Wind is off (or on Ground over Cloud base), and toggles reference when numeric Wind is active.
  Object.assign(intent, { customLayer: 'star-rating', requestedLayer: 'star-rating', windVisible: false, windHeight: 'surface' });
  key('a');
  expect(commands.selectReference).toHaveBeenCalledTimes(2);
  expect(hint).toHaveBeenLastCalledWith('Lift or wind only');
  Object.assign(intent, { customLayer: 'surface-lcl-msl', requestedLayer: 'surface-lcl-msl', windVisible: true, windHeight: 'surface' });
  key('a');
  expect(hint).toHaveBeenLastCalledWith('MSL only');
  Object.assign(intent, { windHeight: 1500 });
  key('a');
  expect(commands.selectReference).toHaveBeenCalledTimes(3);
  Object.assign(intent, { customLayer: null, requestedLayer: null, windVisible: false, windHeight: 'surface' });
  // A non-Latin layout reaches letters by key position.
  key('д', { code: 'KeyL' });
  expect(commands.selectLayer).toHaveBeenLastCalledWith('lift');
  // AltGr letters (Polish ą) type a character, never a shortcut.
  key('ą', { code: 'KeyA', altGr: true });
  expect(commands.selectReference).toHaveBeenCalledTimes(3);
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

it('claims ←/→ before MapLibre on the map canvas, keeps Shift+arrows and +/- on the map, and opens the Windgram on Enter', () => {
  const win = new Window();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('HTMLElement', win.HTMLElement);
  vi.stubGlobal('Node', win.Node);
  const controller = new AbortController();
  try {
    const root = win.document.createElement('div');
    const container = win.document.createElement('div');
    const canvas = win.document.createElement('canvas');
    canvas.tabIndex = 0;
    const chip = win.document.createElement('button');
    const link = win.document.createElement('a');
    link.href = 'https://example.com';
    container.append(canvas);
    root.append(container, chip, link);
    win.document.body.append(root);

    // Simulates MapLibre's HandlerManager keydown listener on map.getCanvasContainer() (bubble phase).
    const mapKeys: string[] = [];
    container.addEventListener('keydown', raw => {
      const event = raw as unknown as KeyboardEvent;
      mapKeys.push(`${event.shiftKey ? 'Shift+' : ''}${event.key}`);
      if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.shiftKey) event.preventDefault();
    });
    // A non-map control that consumes arrows itself still runs before document's bubble listener.
    const chipKeys: string[] = [];
    chip.addEventListener('keydown', raw => {
      const event = raw as unknown as KeyboardEvent;
      if (event.key === 'ArrowRight') { chipKeys.push(event.key); event.preventDefault(); }
    });

    const stepFrame = vi.fn(() => true);
    const zoomIn = vi.fn(), zoomOut = vi.fn();
    const pointAction = vi.fn(), toggleRoute = vi.fn(), routeKey = vi.fn(() => false);
    const pointState = { open: true, expanded: false };
    const forecastState = { expired: false, pendingModel: null as string | null };
    let singleKeys = true;
    const openPopovers: HTMLDetailsElement[] = [];
    installShortcuts({
      root: root as unknown as HTMLElement, signal: controller.signal,
      store: { view: { intent: { value: {} }, wind: { value: { supported: false } }, point: { value: pointState }, forecast: { value: forecastState } } } as unknown as PreviewStore,
      commands: { pointAction, toggleRoute } as unknown as PreviewCommands,
      route: { key: routeKey, escape: () => false },
      popovers: { closeTop: () => false, pressOutside: () => false, get open() { return openPopovers; } },
      point: { isOpen: () => pointState.open, back() {} },
      stepFrame,
      singleKeys: () => singleKeys,
      zoom: { in: zoomIn, out: zoomOut, owns: target => container.contains(target as unknown as typeof canvas) }
    });

    const press = (target: InstanceType<Window['EventTarget']>, key: string, init: { shiftKey?: boolean } = {}) => {
      const event = new win.KeyboardEvent('keydown', { key, shiftKey: init.shiftKey, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event;
    };

    const sheet = win.document.createElement('section');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    root.append(sheet);
    for (const key of ['ArrowRight', 'Delete', 'x']) expect(press(sheet, key).defaultPrevented).toBe(false);
    expect(stepFrame).not.toHaveBeenCalled();
    expect(routeKey).not.toHaveBeenCalled();
    expect(toggleRoute).not.toHaveBeenCalled();
    sheet.remove();

    // ← and → on the map canvas step the hour once and never reach MapLibre's pan handler.
    expect(press(canvas, 'ArrowRight').defaultPrevented).toBe(true);
    expect(press(canvas, 'ArrowLeft').defaultPrevented).toBe(true);
    expect(stepFrame.mock.calls).toEqual([[1], [-1]]);
    expect(mapKeys).toEqual([]);

    // Typing inside the map container keeps ←/→ for the text field even in the capture phase.
    const mapInput = win.document.createElement('input');
    container.append(mapInput);
    press(mapInput, 'ArrowLeft');
    press(mapInput, 'ArrowRight');
    expect(stepFrame).toHaveBeenCalledTimes(2);
    expect(mapKeys).toEqual(['ArrowLeft', 'ArrowRight']);
    mapInput.remove();
    mapKeys.length = 0;

    // Shift+arrows and +/- stay with MapLibre for rotation and zoom.
    expect(press(canvas, 'ArrowRight', { shiftKey: true }).defaultPrevented).toBe(false);
    expect(press(canvas, 'ArrowLeft', { shiftKey: true }).defaultPrevented).toBe(false);
    expect(press(canvas, '+').defaultPrevented).toBe(false);
    expect(press(canvas, '-').defaultPrevented).toBe(false);
    expect(stepFrame).toHaveBeenCalledTimes(2);
    expect([zoomIn.mock.calls.length, zoomOut.mock.calls.length]).toEqual([0, 0]);
    expect(mapKeys).toEqual(['Shift+ArrowRight', 'Shift+ArrowLeft', '+', '-']);

    // Controls outside the map canvas still get arrows first.
    expect(press(chip, 'ArrowRight').defaultPrevented).toBe(true);
    expect(chipKeys).toEqual(['ArrowRight']);
    expect(stepFrame).toHaveBeenCalledTimes(2);

    // Enter opens the Windgram when the point card is open and focus sits on the map canvas (also with single keys off).
    expect(press(canvas, 'Enter').defaultPrevented).toBe(true);
    expect(pointAction).toHaveBeenCalledWith('windgram');
    singleKeys = false;
    expect(press(canvas, 'Enter').defaultPrevented).toBe(true);
    expect(pointAction).toHaveBeenCalledTimes(2);

    // Enter on interactive controls (or their descendants), or while a popover, #shortcut-help, or any role="dialog" is open, does not open the Windgram.
    const chipLabel = win.document.createElement('span');
    chip.append(chipLabel);
    const roleBtn = win.document.createElement('div');
    roleBtn.setAttribute('role', 'button');
    const openDetails = win.document.createElement('details');
    openDetails.open = true;
    const detailsInner = win.document.createElement('div');
    openDetails.append(detailsInner);
    root.append(roleBtn, openDetails);
    expect(press(chip, 'Enter').defaultPrevented).toBe(false);
    expect(press(chipLabel, 'Enter').defaultPrevented).toBe(false);
    expect(press(link, 'Enter').defaultPrevented).toBe(false);
    expect(press(roleBtn, 'Enter').defaultPrevented).toBe(false);
    expect(press(detailsInner, 'Enter').defaultPrevented).toBe(false);

    openPopovers.push(openDetails as unknown as HTMLDetailsElement);
    expect(press(canvas, 'Enter').defaultPrevented).toBe(false);
    openPopovers.length = 0;

    const help = win.document.createElement('section');
    help.id = 'shortcut-help';
    help.setAttribute('role', 'dialog');
    root.append(help);
    expect(press(canvas, 'Enter').defaultPrevented).toBe(false);
    expect(press(help, 'Enter').defaultPrevented).toBe(false);
    help.remove();

    const dialog = win.document.createElement('section');
    dialog.setAttribute('role', 'dialog');
    win.document.body.append(dialog);
    expect(press(canvas, 'Enter').defaultPrevented).toBe(false);
    dialog.remove();

    // Enter when the card is closed, expanded, expired or loading does not open the Windgram.
    pointState.expanded = true;
    expect(press(canvas, 'Enter').defaultPrevented).toBe(false);
    pointState.expanded = false;
    pointState.open = false;
    expect(press(canvas, 'Enter').defaultPrevented).toBe(false);
    pointState.open = true;
    forecastState.expired = true;
    expect(press(canvas, 'Enter').defaultPrevented).toBe(false);
    forecastState.expired = false;
    forecastState.pendingModel = 'icon-d2';
    expect(press(canvas, 'Enter').defaultPrevented).toBe(false);
    expect(pointAction).toHaveBeenCalledTimes(2);
  } finally {
    controller.abort();
    vi.unstubAllGlobals();
    win.close();
  }
});
