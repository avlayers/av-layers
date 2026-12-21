// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { waitFor } from '~tests/wait-for.js';
import { deferred } from '~tests/client-fetch';
import { fixtureBuild } from '~tests/forecast-fixture';
import type { PreviewCommands } from '../app/preview-commands';
import { createStartup } from '../app/startup';
import { layerOptions } from '../features/forecast/forecast-model';
import { createPreviewStore } from '../stores/app-store';

let host: HTMLElement;
beforeEach(() => { vi.resetModules(); host = document.createElement('div'); document.body.append(host); });
afterEach(() => { render(null, host); host.remove(); vi.doUnmock('./sheets'); });
const settings = () => ({ LayersSheet: () => null, KeySheet: () => null, SettingsSheet: () => <section data-sheet="settings" />, HelpSheet: () => null });

/** The shell mounted on a fixture build, with `./sheets` loading as `sheets` says. */
async function mount(sheets: () => Record<string, unknown> | Promise<never>) {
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
  const sheet = (name: string) => (props: { overlay?: string }) => <section data-sheet={props.overlay ?? name} />;
  const { button } = await mount(() => ({ LayersSheet: sheet('layers'), KeySheet: sheet('key'), SettingsSheet: sheet('settings'), HelpSheet: sheet('help') }));
  const open = () => host.querySelector<HTMLElement>('[data-sheet]')?.dataset.sheet;
  button('settings-open').click();
  await waitFor(() => expect(open()).toBe('settings'));
  expect(button('settings-open').hasAttribute('aria-busy')).toBe(false);
  button('layers-open').click();
  await waitFor(() => expect(open()).toBe('layers'));
  button('toggle-clouds').querySelector<HTMLElement>('.sh-key-hit')!.click();
  await waitFor(() => expect(open()).toBe('clouds'));
  button('toggle-rain').querySelector<HTMLElement>('.sh-key-hit')!.click();
  await waitFor(() => expect(open()).toBe('rain'));
  button('help-open').click();
  await waitFor(() => expect(open()).toBe('help'));
  expect(button('help-open').getAttribute('aria-expanded')).toBe('true');
  button('help-open').click();
  await waitFor(() => expect(open()).toBeUndefined());
});

it('reports each failed tap and waits for all failed stylesheets on retry', async () => {
  let online = false;
  const links = () => [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
  const { commands, button } = await mount(() => {
    if (online) return settings();
    for (let i = 0; i < 2; i++) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      document.head.append(link);
      link.dispatchEvent(new Event('error'));
    }
    throw new Error('offline');
  });
  const tap = () => button('settings-open').click();
  const retry = async () => {
    const failed = links();
    tap();
    await waitFor(() => expect(failed.every(link => !link.isConnected)).toBe(true));
    const copies = links();
    expect(copies).toHaveLength(2);
    return copies;
  };
  const failedTap = async (count: number) => {
    await waitFor(() => expect(commands.hint).toHaveBeenCalledTimes(count));
    expect(commands.hint).toHaveBeenLastCalledWith("Couldn't load: try again");
    expect(host.querySelector('[data-sheet]')).toBeNull();
    expect(button('settings-open').hasAttribute('aria-busy')).toBe(false);
  };

  try {
    tap();
    await failedTap(1);
    const failed = await retry();
    failed[0]!.dispatchEvent(new Event('error'));
    await new Promise(resolve => setTimeout(resolve, 0));
    failed[1]!.dispatchEvent(new Event('error'));
    await failedTap(2);

    online = true;
    vi.resetModules();
    const loaded = await retry();
    loaded[0]!.dispatchEvent(new Event('load'));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(host.querySelector('[data-sheet]')).toBeNull();
    loaded[1]!.dispatchEvent(new Event('load'));
    await waitFor(() => expect(host.querySelector('[data-sheet="settings"]')).not.toBeNull());
  } finally {
    for (const link of links()) link.remove();
  }
});

it.each([0, 100])('ignores load failure %i ms after closing Help', async delay => {
  vi.useFakeTimers();
  try {
    const gate = deferred<never>();
    const load = vi.fn(() => gate.promise);
    const { commands, button } = await mount(load);
    button('help-open').click();
    await vi.advanceTimersByTimeAsync(100);
    expect(load).toHaveBeenCalledOnce();
    expect(button('help-open').getAttribute('aria-busy')).toBe('true');
    button('help-open').click();
    await vi.advanceTimersByTimeAsync(delay);
    expect(button('help-open').hasAttribute('aria-busy')).toBe(false);
    gate.reject(new Error('offline'));
    await vi.advanceTimersByTimeAsync(100);
    expect(commands.hint).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('fetches the sheets once the forecast has drawn, before any tap', async () => {
  vi.useFakeTimers();
  try {
    const loaded = vi.fn(settings);
    const { store, button } = await mount(loaded);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(loaded).not.toHaveBeenCalled();
    store.writer.wind({ displayed: true });
    await vi.advanceTimersByTimeAsync(1500);
    expect(loaded).toHaveBeenCalledOnce();
    button('settings-open').click();
    await vi.advanceTimersByTimeAsync(50);
    expect(host.querySelector('[data-sheet="settings"]')).not.toBeNull();
    expect(loaded).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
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
  await waitFor(() => expect(host.querySelector('.distance-scale')!.textContent).toBe('5 km'));
  expect(host.querySelector('#map-controls')!.getAttribute('data-place')).toBe('glance');
  expect(drawn.mock.calls.length).toBe(before);
});
