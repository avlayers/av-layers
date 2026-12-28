import { beforeEach, expect, it, vi } from 'vitest';

const deck = vi.hoisted(() => ({
  overlays: 0,
  layers: [] as { props: { id: string; extensions: unknown[]; iconAtlas?: unknown } }[],
  exitTerrain: vi.fn(),
  atlasScales: [] as number[]
}));
vi.mock('../map/terrain-view', async original => ({
  ...await original<typeof import('../map/terrain-view')>(), exitTerrain: deck.exitTerrain
}));
vi.mock('@deck.gl/maplibre', () => ({ MapLibreOverlay: class { constructor(readonly props: unknown) { deck.overlays++; } setProps({ layers }: { layers: typeof deck.layers }) { deck.layers = layers.filter(Boolean); } finalize() {} } }));
vi.mock('@deck.gl/layers', () => ({ IconLayer: class { constructor(readonly props: unknown) {} } }));
vi.mock('./wind-barbs-atlas', () => ({ BARB_ICON_SIZE: 1, CALM_BARB_KEY: 'calm', LABEL_ICON_SIZE: 1, WindBarbAtlas: class {
  readonly staticImage: { readonly scale: number; readonly id: number };
  readonly dynamicImage = {};
  readonly labelImage = {};
  readonly mapping = {};
  readonly dynamicMapping = {};
  readonly labelMapping = {};
  constructor(readonly scale: number) {
    deck.atlasScales.push(scale);
    this.staticImage = { scale, id: deck.atlasScales.length };
  }
  key() { return 'n5'; }
  labelKey() { return '5'; }
  flushLabels() {}
} }));

import { createPreparationBudget } from '@av/client';
import { WindDeck } from './wind-deck';

beforeEach(() => { deck.overlays = 0; deck.layers = []; deck.exitTerrain.mockClear(); deck.atlasScales.length = 0; });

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

it('shares one depth-tested height pass in hybrid, drops stale failures and releases on exit', async () => {
  let raised = false, warming = true;
  const map = {
    ...crowded('other').map, getTerrain: () => warming ? { source: 'mesh', exaggeration: 0 } : raised ? { source: 'mesh' } : null,
    addLayer: vi.fn(), removeLayer: vi.fn()
  };
  map.getLayer.mockImplementation(id => id === 'av-wind-ground');
  const view = new WindDeck(map as never);
  const options = { style: 'hybrid', visible: true, paused: false, units: 'metric' } as const;
  view.setData({ sample: () => ({ status: 0, u: 1, v: 2 }) }, { bounds: [40, 35, 50, 45], height: 'surface' } as never, 'f1', options);
  expect(map.addLayer).not.toHaveBeenCalled();
  warming = false;
  const toggle = () => {
    raised = !raised;
    map.on.mock.calls.find(([name]) => name === 'terrain')![1]();
  };
  toggle();
  view.setOptions(options);
  expect(deck.overlays).toBe(1);
  expect(map.addLayer).toHaveBeenCalledOnce();
  expect(deck.layers.map(layer => layer.props.id)).toEqual(['av-wind-ground', 'av-wind-particles', 'av-wind-barbs', 'av-wind-labels']);
  expect((deck.layers[1]!.props as Record<string, unknown>).hybrid).toBe(true);
  expect(deck.layers[1]!.props).toMatchObject({ parameters: { blend: true, cullMode: 'none', depthWriteEnabled: false, depthCompare: 'less-equal' } });
  const extension = deck.layers[1]!.props.extensions[0];
  expect(extension).toBeDefined();
  for (const layer of deck.layers.slice(1)) {
    expect(layer.props.extensions[0]).toBe(extension);
    expect(layer.props).toMatchObject({ parameters: { depthWriteEnabled: false, depthCompare: 'less-equal' } });
  }
  view.fail();
  toggle();
  expect(map.removeLayer).toHaveBeenCalledOnce();
  expect(deck.layers).toHaveLength(3);
  expect(deck.layers.every(layer => layer.props.extensions.length === 0)).toBe(true);
  expect(deck.layers[0]!.props).toMatchObject({ parameters: { blend: true, cullMode: 'none', depthWriteEnabled: false, depthCompare: 'always' } });
  toggle();
  await Promise.resolve();
  expect(deck.exitTerrain).not.toHaveBeenCalled();
  view.fail();
  await Promise.resolve();
  expect(deck.exitTerrain).toHaveBeenCalledWith(map);
  view.destroy();
  expect(map.removeLayer).toHaveBeenCalledTimes(2);
});

it('returns flat when wind can only use a separate canvas', async () => {
  const map = { ...crowded('other').map, getTerrain: () => ({ source: 'mesh' }) };
  map.addControl.mockImplementationOnce(() => { throw new Error('no shared GL'); });
  const view = new WindDeck(map as never);
  view.setData(null, { bounds: [40, 35, 50, 45], height: 'surface' } as never, 'f1', { style: 'trails', visible: true, paused: false, units: 'metric' });
  expect(deck.exitTerrain).not.toHaveBeenCalled();
  await Promise.resolve();
  expect(deck.exitTerrain).toHaveBeenCalledWith(map);
  view.destroy();
});

it('separates AGL and MSL field keys at a shared numeric height while keeping same-field resolution upgrades', () => {
  const { map } = crowded('other');
  const view = new WindDeck(map as never);
  const opts = { style: 'trails', visible: true, paused: true, units: 'metric' } as const;
  view.setData(null, { bounds: [40, 35, 50, 45], height: 2000, key: '1:agl:2000:256' } as never, 'f1', opts);
  expect((deck.layers[0]!.props as Record<string, unknown>).fieldKey).toBe('f1|agl:2000');
  view.setData(null, { bounds: [40, 35, 50, 45], height: 2000, key: '2:agl:2000:512' } as never, 'f1', opts);
  expect((deck.layers[0]!.props as Record<string, unknown>).fieldKey).toBe('f1|agl:2000');
  view.setData(null, { bounds: [40, 35, 50, 45], height: 2000, key: '3:msl:2000:256' } as never, 'f1', opts);
  expect((deck.layers[0]!.props as Record<string, unknown>).fieldKey).toBe('f1|msl:2000');
  view.destroy();
});

it('passes paused and occluded props to WindParticleLayer while occluded and restores them on close', () => {
  const { map } = crowded('other');
  const view = new WindDeck(map as never);
  view.setData(null, { bounds: [40, 35, 50, 45], height: 'surface' } as never, 'f1', { style: 'trails', visible: true, paused: false, occluded: true, units: 'metric' });
  expect(deck.layers[0]!.props).toMatchObject({ paused: true, occluded: true });
  view.setOptions({ style: 'trails', visible: true, paused: false, occluded: false, units: 'metric' });
  expect(deck.layers[0]!.props).toMatchObject({ paused: false, occluded: false });
  view.destroy();
});

it('caches scale-2 and scale-4 WindBarbAtlas instances across 3D terrain toggles and isolates per WindDeck instance', () => {
  let raised = false;
  const makeMap = () => {
    const map = {
      ...crowded('other').map,
      getTerrain: () => raised ? { source: 'mesh' } : null,
      addLayer: vi.fn(),
      removeLayer: vi.fn()
    };
    map.getLayer.mockImplementation(id => id === 'av-wind-ground');
    return map;
  };
  const map = makeMap();
  const view = new WindDeck(map as never);
  const opts = { style: 'barbs', visible: true, paused: false, units: 'metric' } as const;
  const field = { sample: () => ({ status: 0, u: 3, v: 4 }) };
  const toggle = () => {
    raised = !raised;
    map.on.mock.calls.find(([name]) => name === 'terrain')![1]();
  };

  view.setData(field, null, 'f1', opts);
  const atlas2d = deck.layers.find(l => l.props.id === 'av-wind-barbs')!.props.iconAtlas;
  expect(deck.atlasScales).toEqual([4]);

  toggle(); // 2D -> 3D
  const atlas3d = deck.layers.find(l => l.props.id === 'av-wind-barbs')!.props.iconAtlas;
  expect(deck.atlasScales).toEqual([4, 2]);
  expect(atlas3d).not.toBe(atlas2d);

  toggle(); // 3D -> 2D (reuses cached scale-4 atlas)
  expect(deck.layers.find(l => l.props.id === 'av-wind-barbs')!.props.iconAtlas).toBe(atlas2d);
  expect(deck.atlasScales).toEqual([4, 2]);

  toggle(); // 2D -> 3D (reuses cached scale-2 atlas)
  expect(deck.layers.find(l => l.props.id === 'av-wind-barbs')!.props.iconAtlas).toBe(atlas3d);
  expect(deck.atlasScales).toEqual([4, 2]);

  // Memory pressure evicts the inactive scale-4 atlas while keeping the active scale-2 atlas intact.
  expect(view.relievePressure()).toBe(true);
  expect(view.relievePressure()).toBe(false);
  expect(deck.layers.find(l => l.props.id === 'av-wind-barbs')!.props.iconAtlas).toBe(atlas3d);
  toggle(); // 3D -> 2D rebuilds the evicted scale-4 atlas
  expect(deck.atlasScales).toEqual([4, 2, 4]);
  const rebuilt2d = deck.layers.find(l => l.props.id === 'av-wind-barbs')!.props.iconAtlas;
  expect(rebuilt2d).not.toBe(atlas2d);

  view.destroy();

  // A new WindDeck instance creates its own cache (old cache was instance-scoped and released on destroy).
  raised = false;
  const view2 = new WindDeck(makeMap() as never);
  view2.setData(field, null, 'f2', opts);
  expect(deck.atlasScales).toEqual([4, 2, 4, 4]);
  expect(deck.layers.find(l => l.props.id === 'av-wind-barbs')!.props.iconAtlas).not.toBe(rebuilt2d);
  view2.destroy();
});
