// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { fixtureBuild } from '~tests/forecast-fixture';
import type { PreviewCommands } from '../app/preview-commands';
import { createStartup } from '../app/startup';
import { layerOptions } from '../features/forecast/forecast-model';
import { createPreviewStore } from '../stores/app-store';

let host: HTMLElement;
beforeEach(() => { vi.resetModules(); host = document.createElement('div'); document.body.append(host); });
afterEach(() => { render(null, host); host.remove(); vi.doUnmock('./sheets'); });
const flush = () => new Promise(resolve => setTimeout(resolve, 30));

/** The shell mounted on a fixture build, with `./sheets` loading as `sheets` says. */
async function mount(sheets: () => Record<string, unknown>) {
  vi.doMock('./sheets', sheets);
  const { App } = await import('./app');
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl'] });
  const store = createPreviewStore(createStartup('', null, false).initial);
  store.writer.forecast({ build, layers: layerOptions(build), selectedFrame: build.manifest.frames[0]!.id! });
  const commands = { hint: vi.fn(), pointElsewhere: () => null };
  render(<App store={store} commands={commands as unknown as PreviewCommands} />, host);
  const button = (id: string) => host.querySelector<HTMLButtonElement>(`#${id}`)!;
  return { store, commands, button };
}

it('opens each sheet from its button once the code is in, and Help closes on its second press', async () => {
  const sheet = (name: string) => () => <section data-sheet={name} />;
  const { button } = await mount(() => ({ LayersSheet: sheet('layers'), KeySheet: sheet('key'), SettingsSheet: sheet('settings'), HelpSheet: sheet('help') }));
  const open = () => host.querySelector<HTMLElement>('[data-sheet]')?.dataset.sheet;
  button('settings-open').click();
  await flush();
  expect(open()).toBe('settings');
  expect(button('settings-open').hasAttribute('aria-busy')).toBe(false);
  button('layers-open').click();
  await flush();
  expect(open()).toBe('layers');
  button('help-open').click();
  await flush();
  expect(open()).toBe('help');
  expect(button('help-open').getAttribute('aria-expanded')).toBe('true');
  button('help-open').click();
  await flush();
  expect(open()).toBeUndefined();
});

it('answers a tap whose sheet cannot load, and loads it on the next', async () => {
  let fail = true;
  const sheet = document.createElement('link');
  sheet.rel = 'stylesheet';
  const { commands, button } = await mount(() => {
    if (fail) { document.head.append(sheet); throw new Error('offline'); }
    return { LayersSheet: () => null, KeySheet: () => null, SettingsSheet: () => <section data-sheet="settings" />, HelpSheet: () => null };
  });
  button('settings-open').click();
  await flush();
  expect(commands.hint).toHaveBeenCalledWith("Couldn't load: try again");
  expect(host.querySelector('[data-sheet]')).toBeNull();
  expect(button('settings-open').hasAttribute('aria-busy')).toBe(false);
  fail = false;
  vi.resetModules();
  button('settings-open').click();
  await flush();
  expect(host.querySelector('[data-sheet="settings"]')).not.toBeNull();
  // The stylesheet whose request failed is asked for again.
  const links = [...document.head.querySelectorAll('link[rel="stylesheet"]')];
  expect(links).toHaveLength(1);
  expect(links[0]).not.toBe(sheet);
  links[0]!.remove();
});

it('fetches the sheets once the forecast has drawn, before any tap', async () => {
  const loaded = vi.fn(() => ({ LayersSheet: () => null, KeySheet: () => null, SettingsSheet: () => <section data-sheet="settings" />, HelpSheet: () => null }));
  const { store, button } = await mount(loaded);
  await new Promise(resolve => setTimeout(resolve, 1600));
  expect(loaded).not.toHaveBeenCalled();
  store.writer.wind({ displayed: true });
  await new Promise(resolve => setTimeout(resolve, 1600));
  expect(loaded).toHaveBeenCalledOnce();
  button('settings-open').click();
  await flush();
  expect(host.querySelector('[data-sheet="settings"]')).not.toBeNull();
  expect(loaded).toHaveBeenCalledOnce();
});

it('redraws only the lines that follow the map when the hour, the scale or the place changes', async () => {
  const drawn = vi.fn(() => null);
  vi.doMock('./field-dock', () => ({ FieldDock: drawn, ClockRamp: () => null }));
  const { store } = await mount(() => ({}));
  vi.doUnmock('./field-dock');
  const before = drawn.mock.calls.length;
  store.writer.notices({ scaleText: '5 km', scaleWidth: 80 });
  store.writer.overlay({ ...store.view.overlay.value, quality: 'detail' });
  store.writer.point({ open: true });
  await flush();
  expect(host.querySelector('.distance-scale')!.textContent).toBe('5 km');
  expect(host.querySelector('#map-controls')!.getAttribute('data-place')).toBe('glance');
  expect(drawn.mock.calls.length).toBe(before);
});
