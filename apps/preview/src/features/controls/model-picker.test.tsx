// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'preact';
import type { PreviewCommands } from '../../app/preview-commands';
import { createStartup } from '../../app/startup';
import { DEVICE_HEADER, discoveryFetch } from '../../platform/discovery';
import { createPreviewStore } from '../../stores/app-store';
import { ModelPicker } from './model-picker';

let host: HTMLElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(() => {
  render(null, host);
  host.remove();
  vi.unstubAllGlobals();
});

it('re-renders reactively when deviceAnswered flips on weak-signal SW fallback and recovery', async () => {
  const store = createPreviewStore(createStartup('', null, false).initial);
  const commands = { modelInView: () => true, selectModel: () => {} } as unknown as PreviewCommands;
  render(<ModelPicker store={store} commands={commands} />, host);

  const summary = () => host.querySelector<HTMLElement>('.model-selected')!;
  expect(summary().hasAttribute('data-offline')).toBe(false);
  expect(host.querySelector('.model-offline')).toBeNull();

  // Weak-signal SW fallback: discovery returns DEVICE_HEADER -> ModelPicker updates reactively.
  vi.stubGlobal('fetch', async () => new Response('{}', { headers: { [DEVICE_HEADER]: '1' } }));
  await discoveryFetch('https://api.test/v1/models/gfs/latest?expand=manifest');
  await vi.waitFor(() => {
    expect(summary().hasAttribute('data-offline')).toBe(true);
    expect(host.querySelector('.model-offline')).not.toBeNull();
  });

  // Live API recovery: discovery returns without DEVICE_HEADER -> offline badge clears reactively.
  vi.stubGlobal('fetch', async () => new Response('{}'));
  await discoveryFetch('https://api.test/v1/catalog');
  await vi.waitFor(() => {
    expect(summary().hasAttribute('data-offline')).toBe(false);
    expect(host.querySelector('.model-offline')).toBeNull();
  });
});
