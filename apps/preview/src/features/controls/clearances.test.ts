import { expect, it } from 'vitest';
import { Window } from 'happy-dom';
import { publishClearances } from './clearances';

it('publishes clearances and removes them on abort', () => {
  const win = new Window();
  const doc = win.document as unknown as Document;
  const prevRO = globalThis.ResizeObserver;
  const observer = { fire: () => {} };
  globalThis.ResizeObserver = class {
    constructor(cb: ResizeObserverCallback) { observer.fire = () => cb([], this as unknown as ResizeObserver); }
    observe() {}
    unobserve() {}
    disconnect() { observer.fire = () => {}; }
  } as unknown as typeof ResizeObserver;

  try {
    const app = doc.createElement('div');
    const dock = doc.createElement('div'); dock.id = 'map-controls';
    const rail = doc.createElement('aside'); rail.id = 'right-rail';
    const topbar = doc.createElement('div'); topbar.id = 'topbar';
    app.getBoundingClientRect = () => ({ top: 0, bottom: 568, left: 0, right: 320, width: 320, height: 568 } as DOMRect);
    dock.getBoundingClientRect = () => ({ top: 434, bottom: 562, left: 8, right: 312, width: 304, height: 128 } as DOMRect);
    rail.getBoundingClientRect = () => ({ top: 12, bottom: 330, left: 260, right: 308, width: 48, height: 318 } as DOMRect);
    topbar.getBoundingClientRect = () => ({ top: 12, bottom: 46, left: 12, right: 252, width: 240, height: 34 } as DOMRect);
    const toasts = doc.createElement('div'); toasts.id = 'toasts';
    app.append(dock, rail, topbar, toasts);
    doc.body.appendChild(app);

    const controller = new AbortController();
    publishClearances(app, controller.signal);
    expect(app.style.getPropertyValue('--dock-clearance')).toBe('134px');
    expect(app.style.getPropertyValue('--rail-clearance')).toBe('330px');
    expect(app.style.getPropertyValue('--topbar-clearance')).toBe('46px');

    Object.defineProperty(toasts, 'offsetHeight', { value: 48, configurable: true });
    observer.fire();
    expect(app.style.getPropertyValue('--toast-height')).toBe('48px');

    controller.abort();
    expect(app.style.getPropertyValue('--toast-height')).toBe('');
    expect(app.style.getPropertyValue('--rail-clearance')).toBe('');
  } finally {
    globalThis.ResizeObserver = prevRO;
    void win.happyDOM.close();
  }
});
