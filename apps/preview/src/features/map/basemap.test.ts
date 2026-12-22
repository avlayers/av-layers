import { expect, it, vi } from 'vitest';
import { WEATHER_CEILING_ID } from '@av/client';
import { applyBasemapTheme, basemapEvent, basemapHealth, basemapReconnect, compositeBasemapStyle, showTerrain } from './basemap';
import { MAP_THEMES, themeOption } from '../../themes/registry';

it('builds OpenFreeMap vector overlays and DEM terrain relief across all 8 soaring themes', () => {
  for (const theme of MAP_THEMES) {
    const style = compositeBasemapStyle(theme);
    expect(style.version).toBe(8);
    expect(style.glyphs).toBe('https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf');
    expect(style.sprite).toBe('https://tiles.openfreemap.org/sprites/ofm_f384/ofm');
    expect(style.sources['terrain-dem']).toMatchObject({ type: 'raster-dem', encoding: 'terrarium' });
    expect(style.sources.openmaptiles).toEqual({
      type: 'vector',
      url: 'https://tiles.openfreemap.org/planet'
    });
    expect(JSON.stringify(style)).not.toMatch(/xcskies/i);
  }

  const stone = compositeBasemapStyle('stone');
  const bgIndex = stone.layers.findIndex(layer => layer.id === 'terrain-background');
  const reliefIndex = stone.layers.findIndex(layer => layer.id === 'terrain-relief');
  const baseHillshadeIndex = stone.layers.findIndex(layer => layer.id === 'terrain-hillshade-base');
  const waterFillIndex = stone.layers.findIndex(layer => layer.id === 'water');
  const topHillshadeIndex = stone.layers.findIndex(layer => layer.id === WEATHER_CEILING_ID);
  const firstSymbolIndex = stone.layers.findIndex(layer => layer.type === 'symbol');

  expect(bgIndex).toBe(0);
  expect(reliefIndex).toBeGreaterThan(bgIndex);
  expect(baseHillshadeIndex).toBeGreaterThan(reliefIndex);
  expect(waterFillIndex).toBeGreaterThan(baseHillshadeIndex);
  expect(topHillshadeIndex).toBeGreaterThan(waterFillIndex);
  expect(topHillshadeIndex).toBeLessThan(firstSymbolIndex);
  expect(stone.layers.some(layer => layer.id === 'waterway' && layer.type === 'line')).toBe(true);
  expect(stone.layers.some(layer => layer.id === 'road_major_motorway' && layer.type === 'line')).toBe(true);
  expect(stone.layers.some(layer => layer.id === 'aero-strip' && layer.type === 'symbol')).toBe(true);
  expect(stone.layers.some(layer => layer.id === 'place-city' && layer.type === 'symbol')).toBe(true);

  const classic = compositeBasemapStyle('classic');
  const classicBg = classic.layers.find(layer => layer.id === 'terrain-background') as { paint?: Record<string, unknown> };
  expect(classicBg.paint?.['background-color']).toBe('#a8c8df');
});

it('updates terrain, water, road, border, and label paint properties in place when switching themes', () => {
  const style = compositeBasemapStyle('stone');
  const layerIds = new Set(style.layers.map(layer => layer.id));
  layerIds.add('terrain-backdrop');
  const setPaintProperty = vi.fn();
  const map = {
    getLayer: (id: string) => (layerIds.has(id) ? { id } : undefined),
    setPaintProperty
  };

  applyBasemapTheme(map, 'classic');
  expect(setPaintProperty).toHaveBeenCalledWith('terrain-background', 'background-color', '#a8c8df');
  expect(setPaintProperty).toHaveBeenCalledWith('water', 'fill-color', '#a8c8df');
  expect(setPaintProperty).toHaveBeenCalledWith('waterway', 'line-color', 'hsl(205, 56%, 73%)');
  expect(setPaintProperty).toHaveBeenCalledWith('aero-strip', 'text-color', 'hsl(209, 100%, 36%)');
  expect(setPaintProperty).toHaveBeenCalledWith('peak-main', 'text-color', 'hsl(115, 100%, 20%)');

  setPaintProperty.mockClear();
  applyBasemapTheme(map, 'slate');
  expect(setPaintProperty).toHaveBeenCalledWith('terrain-background', 'background-color', '#0d1520');
  const relief = setPaintProperty.mock.calls.find(([id]) => id === 'terrain-relief');
  expect(setPaintProperty).toHaveBeenCalledWith('terrain-backdrop', 'color-relief-color', relief![2]);
  expect(setPaintProperty).toHaveBeenCalledWith('water', 'fill-color', '#0d1520');
  expect(setPaintProperty).toHaveBeenCalledWith('waterway', 'line-color', '#244563');
  expect(setPaintProperty).toHaveBeenCalledWith('place-city', 'text-color', '#e2e8f0');
  const slateTop = compositeBasemapStyle('slate').layers.find(layer => layer.id === WEATHER_CEILING_ID) as { paint?: Record<string, unknown> };
  expect(setPaintProperty).toHaveBeenCalledWith(WEATHER_CEILING_ID, 'hillshade-shadow-color', slateTop.paint?.['hillshade-shadow-color']);
  expect(setPaintProperty).toHaveBeenCalledWith(WEATHER_CEILING_ID, 'hillshade-highlight-color', slateTop.paint?.['hillshade-highlight-color']);
  expect(setPaintProperty).toHaveBeenCalledWith(WEATHER_CEILING_ID, 'hillshade-exaggeration', slateTop.paint?.['hillshade-exaggeration']);
});

it('renders av-hillshade-top with multidirectional hillshade and z12-z15 micro-relief ramps across all themes', () => {
  const rgbaAlpha = (color: string): number => {
    const match = /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)$/.exec(color);
    expect(match, `expected rgba color, got ${color}`).not.toBeNull();
    return Number(match![1]);
  };

  for (const theme of MAP_THEMES) {
    const style = compositeBasemapStyle(theme);
    const tokens = themeOption(theme).basemap;
    const base = style.layers.find(layer => layer.id === 'terrain-hillshade-base') as { paint?: Record<string, unknown> };
    const top = style.layers.find(layer => layer.id === WEATHER_CEILING_ID) as { type?: string; source?: string; paint?: Record<string, unknown> };

    expect(top.type).toBe('hillshade');
    expect(top.source).toBe('terrain-dem');
    expect(top.paint?.['hillshade-method']).toBe('multidirectional');
    expect(top.paint?.['hillshade-illumination-anchor']).toBe('map');
    expect(top.paint?.['hillshade-illumination-direction']).toEqual(base.paint?.['hillshade-illumination-direction']);
    expect(top.paint?.['hillshade-illumination-altitude']).toEqual(base.paint?.['hillshade-illumination-altitude']);

    const exag = top.paint?.['hillshade-exaggeration'] as unknown[];
    expect(exag.slice(0, 4)).toEqual(['interpolate', ['linear'], ['zoom'], 12]);
    expect(exag[4]).toBe(tokens.topExaggeration[0]);
    expect(exag[5]).toBe(15);
    expect(exag[6]).toBeGreaterThan(tokens.topExaggeration[0]);
    expect(exag[6]).toBeLessThanOrEqual(0.85);

    for (const [prop, [baseline, high], maxAlpha] of [
      ['hillshade-shadow-color', tokens.topShadow, 0.68],
      ['hillshade-highlight-color', tokens.topHighlight, 0.38]
    ] as const) {
      const ramp = top.paint?.[prop] as unknown[];
      expect(ramp.slice(0, 4)).toEqual(['interpolate', ['linear'], ['zoom'], 12]);
      expect(ramp[4]).toEqual(['literal', [baseline, baseline, baseline, baseline]]);
      expect(ramp[5]).toBe(15);
      const highLiteral = ramp[6] as ['literal', string[]];
      expect(highLiteral[0]).toBe('literal');
      expect(highLiteral[1]).toHaveLength(4);
      expect(highLiteral[1]).toEqual([high, high, high, high]);
      const highAlpha = rgbaAlpha(highLiteral[1][0]!);
      expect(highAlpha).toBeGreaterThan(rgbaAlpha(baseline));
      expect(highAlpha).toBeLessThanOrEqual(maxAlpha);
    }
  }
});

it('can hide every DEM layer until showTerrain, leaving the rest of the style unchanged', () => {
  const shown = compositeBasemapStyle('stone'), hidden = compositeBasemapStyle('stone', true);
  const dem = shown.layers.filter(layer => 'source' in layer && layer.source === 'terrain-dem').map(layer => layer.id);
  expect(dem.length).toBeGreaterThanOrEqual(2);
  for (const [index, layer] of hidden.layers.entries()) {
    if (dem.includes(layer.id)) expect(layer.layout).toMatchObject({ visibility: 'none' });
    else expect(layer).toEqual(shown.layers[index]);
  }
  const setLayoutProperty = vi.fn();
  // Before the style adds its layers there is nothing to show yet.
  expect(showTerrain({ getLayer: () => undefined, setLayoutProperty })).toBe(false);
  expect(showTerrain({ getLayer: id => hidden.layers.find(layer => layer.id === id), setLayoutProperty })).toBe(true);
  expect(setLayoutProperty.mock.calls).toEqual(dem.map(id => [id, 'visibility', 'visible']));
});

it('tells basemap failures from forecast tiles and judges the basemap down only with nothing loading', () => {
  expect(basemapEvent({ sourceId: 'openmaptiles' })).toBe(true);
  expect(basemapEvent({ sourceId: 'terrain-dem' })).toBe(true);
  expect(basemapEvent({ sourceId: 'lift-raster' })).toBe(false);
  expect(basemapEvent({ error: { url: 'https://tiles.openfreemap.org/fonts/Noto/0-255.pbf', status: 503 } })).toBe(true);
  expect(basemapEvent({ error: { url: 'https://tiles.openfreemap.org/sprites/ofm_f384/ofm.json', status: 404 } })).toBe(false);
  expect(basemapEvent({ error: new Error('style') })).toBe(false);
  const health = basemapHealth(30_000, 3);
  expect([health.fail(0), health.fail(1_000), health.fail(2_000)]).toEqual([false, false, true]);
  health.ok(3_000);
  expect([health.fail(4_000), health.fail(5_000), health.fail(6_000)]).toEqual([false, false, false]);
  // Failures spread past the window never add up.
  expect([health.fail(40_000), health.fail(71_000), health.fail(102_000)]).toEqual([false, false, false]);
  expect([health.fail(103_000), health.fail(104_000)]).toEqual([false, true]);
});

it('reloads the basemap only when the network comes back', () => {
  const loaded = { 'terrain-dem': true, openmaptiles: false };
  const setUrl = vi.fn();
  const map = {
    getSource: (id: string) => id in loaded ? { loaded: () => loaded[id as keyof typeof loaded], setUrl } : undefined,
    refreshTiles: vi.fn()
  };
  const reconnect = basemapReconnect(map, true);
  reconnect(true);
  expect(map.refreshTiles).not.toHaveBeenCalled();
  reconnect(false);
  reconnect(true);
  // The vector source whose TileJSON never arrived fetches it again; the loaded terrain refreshes its tiles.
  expect(map.refreshTiles.mock.calls).toEqual([['terrain-dem']]);
  expect(setUrl).toHaveBeenCalledWith('https://tiles.openfreemap.org/planet');
  loaded.openmaptiles = true;
  reconnect(false);
  reconnect(true);
  expect(map.refreshTiles.mock.calls).toEqual([['terrain-dem'], ['terrain-dem'], ['openmaptiles']]);
  // A style without the basemap (offline fixture) has nothing to refresh.
  const bare = { getSource: () => undefined, refreshTiles: vi.fn() };
  const bareReconnect = basemapReconnect(bare, false);
  bareReconnect(true);
  expect(bare.refreshTiles).not.toHaveBeenCalled();
});
