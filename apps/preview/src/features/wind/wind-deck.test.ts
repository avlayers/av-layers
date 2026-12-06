import { beforeEach, expect, it, vi } from 'vitest';

const deck = vi.hoisted(() => ({ overlays: 0 }));
vi.mock('@deck.gl/maplibre', () => ({ MapLibreOverlay: class { constructor() { deck.overlays++; } setProps() {} finalize() {} } }));
vi.mock('@deck.gl/layers', () => ({ IconLayer: class {} }));
vi.mock('./wind-barbs-atlas', () => ({ BARB_ICON_SIZE: 1, CALM_BARB_KEY: 'calm', LABEL_ICON_SIZE: 1, WindBarbAtlas: class {} }));

import { createPreparationBudget } from '@av/client';
import { WindDeck } from './wind-deck';

beforeEach(() => { deck.overlays = 0; });

/** A 10 MiB budget with 4 MiB held by another owner, so the wind display's lease is refused until it is released. */
function crowded(owner: string) {
  const budget = createPreparationBudget(10 * 1024 * 1024, { foregroundReserveBytes: 0 });
  const held = budget.reserve(owner, 4 * 1024 * 1024, 'foreground')!;
  const map = { on: vi.fn(), off: vi.fn(), addControl: vi.fn(), hasControl: () => true, removeControl: vi.fn() };
  return { budget, held, map };
}

it('mounts the wind display only once its lease is held', async () => {
  const { budget, held, map } = crowded('other');
  const view = new WindDeck(map as never, budget);
  expect(deck.overlays).toBe(0);
  expect(view.memory.limited).toBe(true);
  held.release(); await Promise.resolve();
  expect(deck.overlays).toBe(1);
  expect(map.addControl).toHaveBeenCalledTimes(1);
  expect(view.memory.limited).toBe(false);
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
