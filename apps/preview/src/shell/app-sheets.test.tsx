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
  const sheet = (name: string) => (props: { overlay?: string }) => <section data-sheet={props.overlay ?? name} />;
  const { button } = await mount(() => ({ LayersSheet: sheet('layers'), KeySheet: sheet('key'), SettingsSheet: sheet('settings'), HelpSheet: sheet('help') }));
  const open = () => host.querySelector<HTMLElement>('[data-sheet]')?.dataset.sheet;
  button('settings-open').click();
  await flush();
  expect(open()).toBe('settings');
  expect(button('settings-open').hasAttribute('aria-busy')).toBe(false);
  button('layers-open').click();
  await flush();
  expect(open()).toBe('layers');
  button('toggle-clouds').querySelector<HTMLElement>('.sh-key-hit')!.click();
  await flush();
  expect(open()).toBe('clouds');
  button('toggle-rain').querySelector<HTMLElement>('.sh-key-hit')!.click();
  await flush();
  expect(open()).toBe('rain');
  button('help-open').click();
  await flush();
  expect(open()).toBe('help');
  expect(button('help-open').getAttribute('aria-expanded')).toBe('true');
  button('help-open').click();
  await flush();
  expect(open()).toBeUndefined();
});

it('answers each tap whose sheet cannot load, and asks again for the stylesheet that failed', async () => {
  let online = false;
  const first = document.createElement('link');
  first.rel = 'stylesheet';
  // A copy of the failed link answers as the network would.
  const copies: Element[] = [];
  const watch = new MutationObserver(records => {
    for (const node of records.flatMap(record => [...record.addedNodes])) {
      if (node === first || !(node instanceof HTMLLinkElement)) continue;
      copies.push(node);
      if (!online) node.dispatchEvent(new Event('error'));
    }
  });
  watch.observe(document.head, { childList: true });
  const { commands, button } = await mount(() => {
    if (!first.isConnected && !copies.length) { document.head.append(first); first.dispatchEvent(new Event('error')); }
    if (!online) throw new Error('offline');
    return { LayersSheet: () => null, KeySheet: () => null, SettingsSheet: () => <section data-sheet="settings" />, HelpSheet: () => null };
  });
  for (const taps of [1, 2]) {
    button('settings-open').click();
    await flush();
    expect(commands.hint).toHaveBeenCalledTimes(taps);
    expect(commands.hint).toHaveBeenLastCalledWith("Couldn't load: try again");
    expect(host.querySelector('[data-sheet]')).toBeNull();
    expect(button('settings-open').hasAttribute('aria-busy')).toBe(false);
  }
  online = true;
  vi.resetModules();
  button('settings-open').click();
  await flush();
  // The sheet waits for its stylesheet.
  expect(host.querySelector('[data-sheet]')).toBeNull();
  copies[1]!.dispatchEvent(new Event('load'));
  await flush();
  expect(host.querySelector('[data-sheet="settings"]')).not.toBeNull();
  // Each failure left one link, and each next tap replaced it.
  const links = [...document.head.querySelectorAll('link[rel="stylesheet"]')];
  expect(copies).toHaveLength(2);
  expect(links).toEqual([copies[1]]);
  watch.disconnect();
  links[0]!.remove();
});

it('asks again for every stylesheet that failed, one that failed late included', async () => {
  let online = false, round = 0;
  const firsts = [document.createElement('link'), document.createElement('link')];
  for (const link of firsts) link.rel = 'stylesheet';
  const copies: HTMLLinkElement[][] = [];
  const watch = new MutationObserver(records => {
    const added = records.flatMap(record => [...record.addedNodes]).filter((node): node is HTMLLinkElement => node instanceof HTMLLinkElement && !firsts.includes(node));
    if (!added.length) return;
    copies.push(added);
    // Offline, the second copy fails a moment after the first.
    added.forEach((link, index) => setTimeout(() => link.dispatchEvent(new Event(online ? 'load' : 'error')), index * 10));
  });
  watch.observe(document.head, { childList: true });
  const { button } = await mount(() => {
    if (!round++) for (const link of firsts) { document.head.append(link); link.dispatchEvent(new Event('error')); }
    if (!online) throw new Error('offline');
    return { LayersSheet: () => null, KeySheet: () => null, SettingsSheet: () => <section data-sheet="settings" />, HelpSheet: () => null };
  });
  for (let tap = 0; tap < 2; tap++) { button('settings-open').click(); await flush(); await flush(); }
  online = true;
  vi.resetModules();
  button('settings-open').click();
  await flush(); await flush();
  expect(host.querySelector('[data-sheet="settings"]')).not.toBeNull();
  expect(copies.map(list => list.length)).toEqual([2, 2]);
  expect([...document.head.querySelectorAll('link[rel="stylesheet"]')]).toEqual(copies[1]);
  watch.disconnect();
  for (const link of copies[1]!) link.remove();
});

it('says nothing about a load that fails after its sheet was closed', async () => {
  let fail = () => {};
  const gate = new Promise<never>((_, reject) => { fail = () => reject(new Error('offline')); });
  const { commands, button } = await mount(() => gate as unknown as Record<string, unknown>);
  button('help-open').click();
  await flush();
  expect(button('help-open').getAttribute('aria-busy')).toBe('true');
  button('help-open').click();
  await flush();
  fail();
  await flush();
  expect(commands.hint).not.toHaveBeenCalled();
});

it('fetches the sheets once the forecast has drawn, before any tap', async () => {
  vi.useFakeTimers();
  try {
    const loaded = vi.fn(() => ({ LayersSheet: () => null, KeySheet: () => null, SettingsSheet: () => <section data-sheet="settings" />, HelpSheet: () => null }));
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
  await flush();
  expect(host.querySelector('.distance-scale')!.textContent).toBe('5 km');
  expect(host.querySelector('#map-controls')!.getAttribute('data-place')).toBe('glance');
  expect(drawn.mock.calls.length).toBe(before);
});
