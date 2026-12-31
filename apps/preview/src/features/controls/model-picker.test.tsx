// @vitest-environment happy-dom
import { waitFor } from '~tests/wait-for.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from 'preact';
import type { PinnedBuild } from '@av/client';
import type { PreviewCommands } from '../../app/preview-commands';
import { heldModels } from '../../app/pack-wiring';
import { createStartup } from '../../app/startup';
import { discoveryFetch } from '../../platform/discovery';
import { DEVICE_HEADER } from '@av/packs/reply';
import { createPreviewStore } from '../../stores/app-store';
import { ModelPicker } from './model-picker';

let host: HTMLElement;

const fakeBuild = (model: string, cycle: string, fromDevice?: boolean, forcingCycle?: string): PinnedBuild => ({
  manifest: { model, buildId: `${model}-${cycle}`, cycle, source: forcingCycle ? { forcingCycle } : {} },
  templates: {},
  expiresAtMs: Date.parse(cycle) + 96 * 3_600_000,
  ...(fromDevice ? { fromDevice: true } : {}),
}) as unknown as PinnedBuild;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(() => {
  heldModels.value = new Set();
  render(null, host);
  host.remove();
  vi.useRealTimers();
});

it('binds the offline badge to the displayed build fromDevice flag and ignores background checkNewRun() probes', async () => {
  const store = createPreviewStore(createStartup('', null, false).initial);
  const commands = { modelInView: () => true, selectModel: () => {} } as unknown as PreviewCommands;
  const deviceBuild = fakeBuild('gfs', '2026-12-14T00:00:00.000Z', true);
  const liveBuild = fakeBuild('gfs', '2026-12-14T06:00:00.000Z');

  store.writer.forecast({ build: deviceBuild, expired: false });
  render(<ModelPicker store={store} commands={commands} />, host);

  const summary = () => host.querySelector<HTMLElement>('.model-selected')!;
  expect(summary().hasAttribute('data-offline')).toBe(true);
  expect(host.querySelector('.model-offline')).not.toBeNull();

  // Background checkNewRun() /v1/catalog succeeds live without adopting a new build: badge stays bound to deviceBuild.
  vi.stubGlobal('fetch', async () => new Response('{}'));
  await discoveryFetch('https://api.test/v1/catalog');
  await waitFor(() => {
    expect(summary().hasAttribute('data-offline')).toBe(true);
    expect(host.querySelector('.model-offline')).not.toBeNull();
  });

  // Adopting a live build clears the offline badge reactively.
  store.writer.forecast({ build: liveBuild, expired: false });
  await waitFor(() => {
    expect(summary().hasAttribute('data-offline')).toBe(false);
    expect(host.querySelector('.model-offline')).toBeNull();
  });

  // Background checkNewRun() /v1/catalog falls back to SW held.ts (DEVICE_HEADER) while liveBuild is displayed: badge stays clear.
  vi.stubGlobal('fetch', async () => new Response('{}', { headers: { [DEVICE_HEADER]: '1' } }));
  await discoveryFetch('https://api.test/v1/catalog');
  await waitFor(() => {
    expect(summary().hasAttribute('data-offline')).toBe(false);
    expect(host.querySelector('.model-offline')).toBeNull();
  });

  // Adopting a device-held build shows the offline badge reactively.
  store.writer.forecast({ build: deviceBuild, expired: false });
  await waitFor(() => {
    expect(summary().hasAttribute('data-offline')).toBe(true);
    expect(host.querySelector('.model-offline')).not.toBeNull();
  });
});

it('shows late age styling on an explicitly selected 43 h offline WRF-NZ build and keeps a 7 h offline GFS build fresh', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-14T07:00:00.000Z'));

  const store = createPreviewStore(createStartup('', null, false).initial);
  const commands = { modelInView: () => true, selectModel: () => {} } as unknown as PreviewCommands;
  // Queenstown 07Z: 7 h GFS (00Z) vs 43 h WRF-NZ (2026-12-12 12Z, lateAfterHours: 42).
  const gfs7h = fakeBuild('gfs', '2026-12-14T00:00:00.000Z', true);
  const wrfNz43h = fakeBuild('wrf-nz-alps-1p5km', '2026-12-12T12:00:00.000Z', true);

  store.writer.intent({ model: 'auto', requestedRun: null });
  store.writer.forecast({ build: gfs7h, expired: false });
  store.writer.notices({ runAge: '00Z run · 7 h old' });
  render(<ModelPicker store={store} commands={commands} />, host);

  const summary = () => host.querySelector<HTMLElement>('.model-selected')!;
  const runText = () => host.querySelector<HTMLElement>('.model-run-text')!;
  const runMeta = () => host.querySelector<HTMLElement>('.model-run-meta');
  expect(summary().hasAttribute('data-offline')).toBe(true);
  expect(runText().hasAttribute('data-late')).toBe(false);
  expect(runText().getAttribute('title')).toBe('Latest run · Build 00Z');
  expect(runMeta()?.textContent).toBe('Latest runBuild 00Z');

  // Pilot explicitly selects WRF-NZ in ModelPicker: offline badge and late age styling both appear.
  store.writer.intent({ model: 'wrf-nz-alps-1p5km', requestedRun: null });
  store.writer.forecast({ build: wrfNz43h, expired: false });
  store.writer.notices({ runAge: '12Z run · 43 h old' });
  await waitFor(() => {
    expect(summary().hasAttribute('data-offline')).toBe(true);
    expect(runText().hasAttribute('data-late')).toBe(true);
    expect(runText().getAttribute('title')).toBe('Latest run · Late · Build 12Z');
    expect(runMeta()?.hasAttribute('data-late')).toBe(true);
    expect(runMeta()?.hasAttribute('data-pinned')).toBe(false);
    expect(runMeta()?.querySelector('.model-run-status')?.textContent).toBe('Latest run · Late');
    expect(runMeta()?.querySelector('.model-run-cycles')?.textContent).toBe('Build 12Z');
  });

  // A run pinned explicitly by id preserves data-late and distinguishes pinned vs latest without clearing requestedRun.
  store.writer.intent({ requestedRun: wrfNz43h.manifest.buildId });
  await waitFor(() => {
    expect(runText().hasAttribute('data-late')).toBe(true);
    expect(runText().getAttribute('title')).toBe('Pinned run · Late · Build 12Z');
    expect(runMeta()?.hasAttribute('data-late')).toBe(true);
    expect(runMeta()?.hasAttribute('data-pinned')).toBe(true);
    expect(runMeta()?.querySelector('.model-run-status')?.textContent).toBe('Pinned run · Late');
    expect(store.view.intent.value.requestedRun).toBe(wrfNz43h.manifest.buildId);
  });
});

it('distinguishes pinned vs latest and forcing cycle vs build cycle in tooltip and popover', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-14T07:00:00.000Z'));

  const store = createPreviewStore(createStartup('', null, false).initial);
  const commands = { modelInView: () => true, selectModel: () => {} } as unknown as PreviewCommands;
  // WRF-NZ 12Z build forced by 06Z parent run, 43 h past build cycle (lateAfterHours: 42).
  const wrfForcedLate = fakeBuild('wrf-nz-alps-1p5km', '2026-12-12T12:00:00.000Z', false, '2026-12-12T06:00:00.000Z');
  // Fresh WRF-VA 12Z build forced by 06Z parent run, 1 h old.
  const wrfForcedFresh = fakeBuild('wrf-va-1km', '2026-12-14T06:00:00.000Z', false, '2026-12-14T00:00:00.000Z');

  store.writer.intent({ model: 'wrf-nz-alps-1p5km', requestedRun: wrfForcedLate.manifest.buildId });
  store.writer.forecast({ build: wrfForcedLate, expired: false });
  store.writer.notices({ runAge: '06Z run · 49 h old' });
  render(<ModelPicker store={store} commands={commands} />, host);

  const runText = () => host.querySelector<HTMLElement>('.model-run-text')!;
  const runMeta = () => host.querySelector<HTMLElement>('.model-run-meta')!;
  expect(runText().hasAttribute('data-late')).toBe(true);
  expect(runText().getAttribute('title')).toBe('Pinned run · Late · Forcing 06Z · Build 12Z');
  expect(runMeta().hasAttribute('data-late')).toBe(true);
  expect(runMeta().hasAttribute('data-pinned')).toBe(true);
  expect(runMeta().querySelector('.model-run-status')?.textContent).toBe('Pinned run · Late');
  expect(runMeta().querySelector('.model-run-cycles')?.textContent).toBe('Forcing 06Z · Build 12Z');
  expect(store.view.intent.value.requestedRun).toBe(wrfForcedLate.manifest.buildId);

  // Fresh pinned run with forcing cycle keeps pinned label without data-late.
  store.writer.intent({ model: 'wrf-va-1km', requestedRun: wrfForcedFresh.manifest.buildId });
  store.writer.forecast({ build: wrfForcedFresh, expired: false });
  store.writer.notices({ runAge: '00Z run · 7 h old' });
  await waitFor(() => {
    expect(runText().hasAttribute('data-late')).toBe(false);
    expect(runText().getAttribute('title')).toBe('Pinned run · Forcing 00Z · Build 06Z');
    expect(runMeta().hasAttribute('data-late')).toBe(false);
    expect(runMeta().hasAttribute('data-pinned')).toBe(true);
    expect(runMeta().querySelector('.model-run-status')?.textContent).toBe('Pinned run');
    expect(runMeta().querySelector('.model-run-cycles')?.textContent).toBe('Forcing 00Z · Build 06Z');
  });
});

it('indicates device-held models in the picker and dims unheld models offline without disabling retry', async () => {
  const store = createPreviewStore(createStartup('', null, false).initial);
  const selectModel = vi.fn();
  const commands = { modelInView: () => true, selectModel } as unknown as PreviewCommands;
  const gfsDevice = fakeBuild('gfs', '2026-12-14T00:00:00.000Z', true);

  store.writer.intent({ model: 'gfs', requestedRun: null });
  store.writer.forecast({ build: gfsDevice, expired: false });
  heldModels.value = new Set(['gfs', 'wrf-nz-alps-1p5km']);
  render(<ModelPicker store={store} commands={commands} />, host);

  const button = (id: string) => host.querySelector<HTMLButtonElement>(`.model-button[value="${id}"]`)!;
  for (const id of ['auto', 'gfs', 'wrf-nz-alps-1p5km']) {
    expect(button(id).hasAttribute('data-held')).toBe(true);
    expect(button(id).hasAttribute('data-unavailable')).toBe(false);
    expect(button(id).querySelector('.model-held')?.getAttribute('aria-label')).toBe('On device');
  }
  for (const id of ['icon-eu', 'rrfs']) {
    expect(button(id).hasAttribute('data-held')).toBe(false);
    expect(button(id).hasAttribute('data-unavailable')).toBe(true);
    expect(button(id).querySelector('.model-held')).toBeNull();
    expect(button(id).disabled).toBe(false);
  }

  // Clicking an unheld model still invokes selectModel; if the switch fails and preserves GFS, the chip keeps GFS.
  button('icon-eu').click();
  expect(selectModel).toHaveBeenCalledWith('icon-eu');
  expect(host.querySelector('.model-name')?.textContent).toBe('GFS');

  // Even before the packs chunk populates heldModels, an active fromDevice build marks itself and Auto as held.
  heldModels.value = new Set();
  await waitFor(() => {
    expect(button('gfs').hasAttribute('data-held')).toBe(true);
    expect(button('auto').hasAttribute('data-held')).toBe(true);
    expect(button('wrf-nz-alps-1p5km').hasAttribute('data-held')).toBe(false);
  });
});

it('keeps the model list open to a second choice while a model loads, and closes it once the map failed', async () => {
  const store = createPreviewStore(createStartup('', null, false).initial);
  const selectModel = vi.fn();
  render(<ModelPicker store={store} commands={{ modelInView: () => true, selectModel } as unknown as PreviewCommands} />, host);
  const button = () => host.querySelector<HTMLButtonElement>('.model-button[value="icon"]')!;
  store.writer.forecast({ build: fakeBuild('gfs', '2026-12-14T06:00:00.000Z'), pendingModel: 'icon-eu' });
  await waitFor(() => expect(button().disabled).toBe(false));
  button().click();
  expect(selectModel).toHaveBeenCalledWith('icon');
  store.writer.forecast({ mapFailed: true });
  await waitFor(() => expect(button().disabled).toBe(true));
});
