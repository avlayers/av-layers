import { beforeEach, expect, it, vi } from 'vitest';

const deck = vi.hoisted(() => ({ overlays: 0 }));
vi.mock('@deck.gl/maplibre', () => ({ MapLibreOverlay: class { constructor(readonly props: unknown) { deck.overlays++; } setProps() {} finalize() {} } }));
vi.mock('@deck.gl/layers', () => ({ IconLayer: class {} }));
vi.mock('./wind-barbs-atlas', () => ({ BARB_ICON_SIZE: 1, CALM_BARB_KEY: 'calm', LABEL_ICON_SIZE: 1, WindBarbAtlas: class {} }));

import { createPreparationBudget } from '@av/client';
import { WindDeck } from './wind-deck';

beforeEach(() => { deck.overlays = 0; });

/** A 10 MiB budget with 4 MiB held by another owner, so the wind display's lease is refused until it is released. */
function crowded(owner: string) {
  const budget = createPreparationBudget(10 * 1024 * 1024, { foregroundReserveBytes: 0 });
  const held = budget.reserve(owner, 4 * 1024 * 1024, 'foreground')!;
  const map = { on: vi.fn(), off: vi.fn(), addControl: vi.fn(), hasControl: () => true, removeControl: vi.fn(),
    getLayer: vi.fn(), getZoom: () => 5, getCenter: () => ({ lng: 45 }),
    getBounds: () => ({ getWest: () => 44, getEast: () => 46, getSouth: () => 39, getNorth: () => 41 }) };
  return { budget, held, map };
}

it('mounts the wind display only once its lease is held', async () => {
  const { budget, held, map } = crowded('other');
  const view = new WindDeck(map as never, budget);
  view.setData(null, { bounds: [40, 35, 50, 45], height: 'surface' } as never, 'f1', { style: 'trails', visible: true, paused: false, units: 'metric' });
  expect(view.renderState).toMatchObject({ generation: 0, failed: true });
  expect(deck.overlays).toBe(0);
  expect(view.memory.limited).toBe(true);
  held.release(); await Promise.resolve();
  expect(deck.overlays).toBe(1);
  expect(map.addControl).toHaveBeenCalledTimes(1);
  expect(view.memory.limited).toBe(false);
  expect(view.renderState.generation).toBe(0);
  const { props } = map.addControl.mock.calls[0]![0];
  props.onAfterRender();
  expect(view.renderState.generation).toBe(view.renderState.installedGeneration);
  props.onError(new Error('draw'));
  props.onAfterRender();
  expect(view.renderState).toMatchObject({ generation: 0, failed: true });
  view.destroy();
});

it('ignores callbacks from failed mounts after a successful style restore', () => {
  const { map } = crowded('other');
  map.addControl.mockImplementation(() => { throw new Error('mount'); });
  const view = new WindDeck(map as never);
  view.setData(null, { bounds: [40, 35, 50, 45], height: 'surface' } as never, 'f1', { style: 'trails', visible: true, paused: false, units: 'metric' });
  expect(map.addControl.mock.calls.map(([overlay]) => overlay.props.interleaved)).toEqual([true, false]);
  expect(view.renderState).toMatchObject({ generation: 0, failed: true });
  map.addControl.mockImplementation(() => {});
  map.on.mock.calls.find(([event]) => event === 'style.load')![1]();
  map.addControl.mock.calls[0]![0].props.onAfterRender();
  expect(view.renderState.generation).toBe(0);
  map.addControl.mock.calls[2]![0].props.onAfterRender();
  expect(view.renderState).toMatchObject({ generation: 1, installedGeneration: 1, failed: false });
  view.destroy();
});

it('asks for display memory when its lease is refused and mounts once it is freed', async () => {
  const { budget, held, map } = crowded('raster');
  const relieve = vi.fn(() => { held.release(); });
  const view = new WindDeck(map as never, budget, relieve);
  expect(relieve).toHaveBeenCalledWith(8 * 1024 * 1024);
  await Promise.resolve();
  expect(deck.overlays).toBe(1);
  view.destroy();
});

it('asks again with each field while its lease is still refused', () => {
  const { budget, held, map } = crowded('raster');
  const relieve = vi.fn();
  const view = new WindDeck(map as never, budget, relieve);
  try { view.setData({} as never, null, 'f1', {} as never); } catch { /* rendering needs a real map */ }
  expect(relieve).toHaveBeenCalledTimes(2);
  view.destroy(); held.release();
});

// `ensureAttached` names @deck.gl/maplibre's internal layer-group ids; an upgrade that renames them fails here.
it('matches the layer-group ids @deck.gl/maplibre creates', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../../../node_modules/@deck.gl/maplibre/dist/layer-utils.js', import.meta.url), 'utf8');
  expect(source).toContain("'deck-maplibre-layer-group-last'");
  expect(source).toContain('deck-maplibre-layer-group-before:');
});
