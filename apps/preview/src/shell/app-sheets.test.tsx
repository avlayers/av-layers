// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { act } from 'preact/test-utils';
import { loadVersions, versionsWith, type AppVersion } from '@av/versions';
import { waitFor } from '~tests/wait-for.js';
import { deferred } from '~tests/client-fetch';
import { fixtureBuild } from '~tests/forecast-fixture';
import type { PreviewCommands } from '../app/preview-commands';
import { createStartup } from '../app/startup';
import { layerOptions } from '../features/forecast/forecast-model';
import { createPreviewStore } from '../stores/app-store';

vi.mock(import('@av/versions'), async original => ({ ...await original(), loadVersions: vi.fn(async () => []) }));

let host: HTMLElement;
beforeEach(() => { vi.resetModules(); host = document.createElement('div'); document.body.append(host); });
afterEach(() => { render(null, host); host.remove(); vi.doUnmock('./sheets'); vi.doUnmock('../features/guide/guide-view'); });
const settings = () => ({ LayersSheet: () => null, KeySheet: () => null, SettingsSheet: () => <section data-sheet="settings" />, HelpSheet: () => null });

/** The shell mounted on a fixture build, with `./sheets` loading as `sheets` says. */
async function mount(sheets: () => Record<string, unknown> | Promise<never>) {
  vi.doMock('./sheets', sheets);
  const { App } = await import('./app');
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl'] });
  const store = createPreviewStore(createStartup('', null, false).initial);
  store.writer.forecast({ build, layers: layerOptions(build), selectedFrame: build.manifest.frames[0]!.id! });
  const commands = { hint: vi.fn(), pointElsewhere: () => null };
  render(<App view={store.view} commands={commands as unknown as PreviewCommands} />, host);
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

it('ignores an older deployment response when Settings reopens', async () => {
  const earlier = deferred<readonly AppVersion[]>();
  vi.mocked(loadVersions).mockClear().mockReturnValueOnce(earlier.promise).mockResolvedValueOnce(versionsWith('v2'));
  const { button } = await mount(() => ({
    ...settings(),
    SettingsSheet: ({ versions }: { versions: readonly AppVersion[] }) => <section data-front={versions.find(v => v.path === '/')?.name} />,
    HelpSheet: () => <section data-sheet="help" />
  }));
  button('settings-open').click();
  await waitFor(() => expect(loadVersions).toHaveBeenCalledOnce());
  button('help-open').click();
  await waitFor(() => expect(host.querySelector('[data-sheet="help"]')).not.toBeNull());
  button('settings-open').click();
  const front = () => host.querySelector<HTMLElement>('[data-front]')?.dataset.front;
  await waitFor(() => expect(front()).toBe('v2'));
  await act(async () => { earlier.resolve(versionsWith('v1')); await earlier.promise; });
  expect(front()).toBe('v2');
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

it('lazy-loads Guide from Settings and Help, keeps Settings mounted on load/failure, retries, and restores root focus', async () => {
  let online = false;
  vi.doMock('../features/guide/guide-view', () => {
    if (!online) throw new Error('offline');
    return {
      GuideView: ({ onBack, onClose, backLabel }: { onBack: () => void; onClose: () => void; backLabel?: string }) => (
        <section data-sheet="guide" data-back={backLabel}>
          <button type="button" id="guide-back" onClick={onBack}>Back</button>
          <button type="button" id="guide-close" onClick={onClose}>Close</button>
        </section>
      )
    };
  });
  const { commands, button } = await mount(() => ({
    LayersSheet: () => null,
    KeySheet: () => null,
    HelpSheet: ({ onGuide, guideLoading }: { onGuide?: () => void; guideLoading?: boolean }) => (
      <section data-sheet="help"><button type="button" id="help-guide" aria-busy={guideLoading || undefined} onClick={onGuide}>Guide</button></section>
    ),
    SettingsSheet: ({ onGuide, guideLoading }: { onGuide: () => void; guideLoading?: boolean }) => (
      <section data-sheet="settings"><button type="button" id="settings-guide" aria-busy={guideLoading || undefined} onClick={onGuide}>Guide</button></section>
    )
  }));
  button('settings-open').focus();
  button('settings-open').click();
  await waitFor(() => expect(host.querySelector('#settings-guide')).not.toBeNull());
  host.querySelector<HTMLButtonElement>('#settings-guide')!.click();
  await waitFor(() => expect(commands.hint).toHaveBeenCalledWith("Couldn't load: try again"));
  // Failure keeps Settings open for a 1-tap retry instead of dropping back to the map.
  expect(host.querySelector('[data-sheet="settings"]')).not.toBeNull();
  expect(host.querySelector('[data-sheet="guide"]')).toBeNull();

  online = true;
  vi.resetModules();
  host.querySelector<HTMLButtonElement>('#settings-guide')!.click();
  await waitFor(() => expect(host.querySelector('[data-sheet="guide"]')).not.toBeNull());
  expect(host.querySelector('[data-sheet="guide"]')?.getAttribute('data-back')).toBe('Settings');
  host.querySelector<HTMLButtonElement>('#guide-back')!.click();
  await waitFor(() => expect(host.querySelector('[data-sheet="settings"]')).not.toBeNull());

  // Re-open Guide and close it directly: root opener (#settings-open) receives focus back.
  host.querySelector<HTMLButtonElement>('#settings-guide')!.click();
  await waitFor(() => expect(host.querySelector('#guide-close')).not.toBeNull());
  host.querySelector<HTMLButtonElement>('#guide-close')!.click();
  await waitFor(() => expect(host.querySelector('[data-sheet="guide"]')).toBeNull());
  expect(document.activeElement).toBe(button('settings-open'));

  // Help -> Guide works too and labels Back as Help.
  button('help-open').click();
  await waitFor(() => expect(host.querySelector('#help-guide')).not.toBeNull());
  host.querySelector<HTMLButtonElement>('#help-guide')!.click();
  await waitFor(() => expect(host.querySelector('[data-sheet="guide"]')?.getAttribute('data-back')).toBe('Help'));
});

it('marks #help-open busy and expanded while Guide loads from Help, and cancels cleanly if closed mid-load', async () => {
  const gate = deferred<{ GuideView: () => null }>();
  vi.doMock('../features/guide/guide-view', () => gate.promise);
  const { commands, button } = await mount(() => ({
    LayersSheet: () => null,
    KeySheet: () => null,
    SettingsSheet: () => null,
    HelpSheet: ({ onGuide, onClose, guideLoading }: { onGuide?: () => void; onClose: () => void; guideLoading?: boolean }) => (
      <section data-sheet="help">
        <button type="button" id="help-guide" aria-busy={guideLoading || undefined} onClick={onGuide}>Guide</button>
        <button type="button" id="help-close" onClick={onClose}>Close</button>
      </section>
    )
  }));
  button('help-open').click();
  await waitFor(() => expect(host.querySelector('#help-guide')).not.toBeNull());
  host.querySelector<HTMLButtonElement>('#help-guide')!.click();
  await waitFor(() => expect(host.querySelector('#help-guide')?.getAttribute('aria-busy')).toBe('true'));
  expect(button('help-open').getAttribute('aria-busy')).toBe('true');
  expect(button('help-open').getAttribute('aria-expanded')).toBe('true');
  expect(button('settings-open').hasAttribute('aria-busy')).toBe(false);

  // Toggling #help-open while Guide is loading from Help closes Help and cancels the pending open cleanly with no failure toast.
  button('help-open').click();
  await waitFor(() => expect(host.querySelector('[data-sheet="help"]')).toBeNull());
  expect(button('help-open').hasAttribute('aria-busy')).toBe(false);
  expect(button('help-open').getAttribute('aria-expanded')).toBe('false');
  gate.reject(new Error('offline'));
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(commands.hint).not.toHaveBeenCalled();
});

it('closes a sheet that throws with the map still redrawing, reports it once, and opens it again on the next tap', async () => {
  const reportError = vi.fn();
  vi.stubGlobal('reportError', reportError);
  try {
    const { store, commands, button } = await mount(() => ({
      ...settings(),
      // Like `Sheet`: takes focus on open and hands it back to its opener as it unmounts.
      SettingsSheet: ({ view }: { view: typeof store.view }) => {
        const ref = useRef<HTMLElement>(null);
        useLayoutEffect(() => {
          const opener = document.activeElement as HTMLElement;
          ref.current!.focus();
          return () => opener.focus();
        }, []);
        if (view.notices.value.scaleText === 'broken') throw new Error('sheet');
        return <section ref={ref} data-sheet="settings" tabIndex={-1} />;
      }
    }));
    button('settings-open').focus();
    button('settings-open').click();
    await waitFor(() => expect(document.activeElement).toBe(host.querySelector('[data-sheet="settings"]')));
    act(() => store.writer.notices({ scaleText: 'broken', scaleWidth: 80 }));
    // The scale bar sits deeper than the sheet, so it renders after the throw in the same pass.
    expect(host.querySelector('.distance-scale')!.textContent).toBe('broken');
    expect(host.querySelector('[data-sheet]')).toBeNull();
    expect(commands.hint).toHaveBeenCalledWith("Couldn't load: try again");
    expect(reportError).toHaveBeenCalledOnce();
    await waitFor(() => expect(document.activeElement).toBe(button('settings-open')));
    act(() => store.writer.notices({ scaleText: '5 km', scaleWidth: 80 }));
    button('settings-open').click();
    await waitFor(() => expect(host.querySelector('[data-sheet="settings"]')).not.toBeNull());
  } finally {
    vi.unstubAllGlobals();
  }
});
