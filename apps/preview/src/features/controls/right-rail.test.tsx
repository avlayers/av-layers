import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { Window } from 'happy-dom';
import type { PreviewCommands } from '../../app/preview-commands';
import { createStartup } from '../../app/startup';
import { createPreviewStore } from '../../stores/app-store';
import { RightRail } from './right-rail';

describe('RightRail desktop zoom control', () => {
  let win: Window, host: HTMLElement, prevDoc: Document;

  beforeEach(() => {
    win = new Window();
    prevDoc = globalThis.document;
    globalThis.document = win.document as unknown as Document;
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  });

  function mount(forecastPatch: Parameters<ReturnType<typeof createPreviewStore>['writer']['forecast']>[0] = {}) {
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast(forecastPatch);
    const commands = {
      zoomIn: vi.fn(),
      zoomOut: vi.fn(),
      locate: vi.fn(),
      setPeeking: vi.fn(),
      toggleRoute: vi.fn(),
      hint: vi.fn(),
      prepareSiteSearch: vi.fn(),
      findSites: vi.fn(() => []),
      searchMarks: vi.fn(() => null),
      locateForSearch: vi.fn(),
      openSite: vi.fn()
    };
    render(<RightRail store={store} commands={commands as unknown as PreviewCommands} />, host);
    return { store, commands };
  }

  it('renders a joined +/- zoom group above ShortcutHelp, keeps WindChip last, and invokes zoom commands', () => {
    const { commands } = mount();
    const rail = host.querySelector('#right-rail')!;
    expect(rail.lastElementChild?.classList.contains('wind-height')).toBe(true);

    const group = rail.querySelector<HTMLElement>('.map-zoom.glass')!;
    expect(group).not.toBeNull();
    expect(group.getAttribute('role')).toBe('group');
    expect(group.getAttribute('aria-label')).toBe('Map zoom');

    const children = [...rail.children];
    expect(children.indexOf(group)).toBeLessThan(children.indexOf(rail.querySelector('#shortcut-help')!));

    const zoomIn = group.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!;
    const zoomOut = group.querySelector<HTMLButtonElement>('button[aria-label="Zoom out"]')!;
    expect(zoomIn.getAttribute('title')).toBe('Zoom in (+)');
    expect(zoomIn.getAttribute('aria-keyshortcuts')).toBe('+ =');
    expect(zoomOut.getAttribute('title')).toBe('Zoom out (−)');
    expect(zoomOut.getAttribute('aria-keyshortcuts')).toBe('-');
    expect(zoomIn.disabled).toBe(false);
    expect(zoomOut.disabled).toBe(false);

    zoomIn.click();
    zoomOut.click();
    expect(commands.zoomIn).toHaveBeenCalledTimes(1);
    expect(commands.zoomOut).toHaveBeenCalledTimes(1);
  });

  it('disables zoom buttons at zoom limits and when the map has failed', async () => {
    const { store } = mount({ atMaxZoom: true, atMinZoom: false });
    const zoomIn = () => host.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!;
    const zoomOut = () => host.querySelector<HTMLButtonElement>('button[aria-label="Zoom out"]')!;
    const flush = () => new Promise(resolve => setTimeout(resolve, 0));

    expect(zoomIn().disabled).toBe(true);
    expect(zoomOut().disabled).toBe(false);

    store.writer.forecast({ atMaxZoom: false, atMinZoom: true });
    await flush();
    expect(zoomIn().disabled).toBe(false);
    expect(zoomOut().disabled).toBe(true);

    store.writer.forecast({ atMaxZoom: false, atMinZoom: false, mapFailed: true });
    await flush();
    expect(zoomIn().disabled).toBe(true);
    expect(zoomOut().disabled).toBe(true);
  });

  it('hides .map-zoom on narrow or coarse-pointer viewports and trims touching ::before hit edges', () => {
    const css = readFileSync(new URL('./right-rail.css', import.meta.url), 'utf8');
    expect(css).toContain('@media (max-width: 760px), (hover: none) and (pointer: coarse) { .map-zoom { display: none; } }');
    expect(css).toContain('.map-zoom-btn:first-child::before { bottom: 0; }');
    expect(css).toContain('.map-zoom-btn:last-child::before { top: 0; }');
  });
});
