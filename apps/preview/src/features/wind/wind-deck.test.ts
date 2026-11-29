import { expect, it, vi } from 'vitest';

const deck = vi.hoisted(() => ({ overlays: 0 }));
vi.mock('@deck.gl/maplibre', () => ({ MapLibreOverlay: class { constructor() { deck.overlays++; } setProps() {} finalize() {} } }));
vi.mock('@deck.gl/layers', () => ({ IconLayer: class {} }));
vi.mock('./wind-barbs-atlas', () => ({ BARB_ICON_SIZE: 1, CALM_BARB_KEY: 'calm', LABEL_ICON_SIZE: 1, WindBarbAtlas: class {} }));

import { createPreparationBudget } from '@av/client';
import { WindDeck } from './wind-deck';

it('mounts the wind display only once its lease is held', async () => {
  const budget = createPreparationBudget(10 * 1024 * 1024, { foregroundReserveBytes: 0 });
  const held = budget.reserve('other', 4 * 1024 * 1024, 'foreground')!;
  const map = { on: vi.fn(), off: vi.fn(), addControl: vi.fn(), hasControl: () => true, removeControl: vi.fn() };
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
  deck.overlays = 0;
  const budget = createPreparationBudget(10 * 1024 * 1024, { foregroundReserveBytes: 0 });
  const held = budget.reserve('raster', 4 * 1024 * 1024, 'foreground')!;
  const map = { on: vi.fn(), off: vi.fn(), addControl: vi.fn(), hasControl: () => true, removeControl: vi.fn() };
  const relieve = vi.fn(() => { held.release(); });
  const view = new WindDeck(map as never, budget, relieve);
  expect(relieve).toHaveBeenCalledWith(8 * 1024 * 1024);
  await Promise.resolve();
  expect(deck.overlays).toBe(1);
  view.destroy();
});

it('asks again with each field while its lease is still refused', () => {
  const budget = createPreparationBudget(10 * 1024 * 1024, { foregroundReserveBytes: 0 });
  const held = budget.reserve('raster', 4 * 1024 * 1024, 'foreground')!;
  const map = { on: vi.fn(), off: vi.fn(), addControl: vi.fn(), hasControl: () => true, removeControl: vi.fn() };
  const relieve = vi.fn();
  const view = new WindDeck(map as never, budget, relieve);
  try { view.setData({} as never, null, 'f1', {} as never); } catch { /* rendering needs a real map */ }
  expect(relieve).toHaveBeenCalledTimes(2);
  view.destroy(); held.release();
});
