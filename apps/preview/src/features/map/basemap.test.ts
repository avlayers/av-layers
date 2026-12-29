import { expect, it, vi } from 'vitest';
import { WEATHER_CEILING_ID } from '@av/client';
import { applyBasemapTheme, BasemapChannel, basemapEvent, basemapHealth, basemapReconnect, compositeBasemapStyle, effectiveMapTheme, ensureSatelliteMeta, parseSatelliteChoice, resolveSatelliteMode, SATELLITE_LAYER_ID, SATELLITE_SOURCE_ID, sanitizeAttributionHtml, satelliteCreditsForView, satelliteSeasonsAvailable, satelliteTileUrl, showTerrain } from './basemap';
import type { ChannelView } from '../../channels/channel';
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
  const loaded = { 'terrain-dem': true, openmaptiles: false, [SATELLITE_SOURCE_ID]: true };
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
  // The vector source whose TileJSON never arrived fetches it again; the loaded terrain and satellite sources refresh their tiles.
  expect(map.refreshTiles.mock.calls).toEqual([['terrain-dem'], [SATELLITE_SOURCE_ID]]);
  expect(setUrl).toHaveBeenCalledWith('https://tiles.openfreemap.org/planet');
  loaded.openmaptiles = true;
  reconnect(false);
  reconnect(true);
  expect(map.refreshTiles.mock.calls).toEqual([['terrain-dem'], [SATELLITE_SOURCE_ID], ['terrain-dem'], ['openmaptiles'], [SATELLITE_SOURCE_ID]]);
  // A style without the basemap (offline fixture) has nothing to refresh.
  const bare = { getSource: () => undefined, refreshTiles: vi.fn() };
  const bareReconnect = basemapReconnect(bare, false);
  bareReconnect(true);
  expect(bare.refreshTiles).not.toHaveBeenCalled();
});

it('mounts satellite raster lazily, hides water and DEM shadows while active, swaps vectors to slate halos, and degrades offline', () => {
  const style = compositeBasemapStyle('stone', true);
  expect(style.sources[SATELLITE_SOURCE_ID]).toBeUndefined();
  const layers = new Map<string, { id: string; visibility?: string }>(style.layers.map(l => [l.id, { id: l.id, visibility: (l.layout as { visibility?: string } | undefined)?.visibility ?? 'visible' }]));
  const sources = new Map<string, unknown>();
  const setPaintProperty = vi.fn();
  const addSource = vi.fn((id: string, src: unknown) => { sources.set(id, src); });
  const addLayer = vi.fn((layer: { id: string }) => { layers.set(layer.id, { id: layer.id, visibility: 'visible' }); });
  const setLayoutProperty = vi.fn((id: string, name: string, value: string) => {
    if (name === 'visibility' && layers.has(id)) layers.get(id)!.visibility = value;
  });
  const map = {
    getLayer: (id: string) => layers.get(id),
    getSource: (id: string) => sources.get(id),
    addSource,
    addLayer,
    getLayoutProperty: (id: string, name: string) => name === 'visibility' ? layers.get(id)?.visibility : undefined,
    setLayoutProperty,
    setPaintProperty
  };

  let online = true;
  const channel = new BasemapChannel(map, 'stone', { tiles: 'https://tiles.windmark.app/v1/satellite/{z}/{x}/{y}', online: () => online });
  const baseView = { theme: 'stone', satelliteVisible: false, satelliteActive: false } as unknown as ChannelView;

  // Off at start: 0 satellite sources mounted.
  channel.update(baseView);
  expect(addSource).not.toHaveBeenCalled();

  // Toggling Satellite on before showTerrain mounts source/layer above DEM relief (before water), hides water & top hillshade, and applies slate vector halos.
  channel.update({ ...baseView, satelliteVisible: true, satelliteActive: true });
  expect(addSource).toHaveBeenCalledWith(SATELLITE_SOURCE_ID, expect.objectContaining({ type: 'raster', tiles: ['https://tiles.windmark.app/v1/satellite/{z}/{x}/{y}'] }));
  expect(addLayer).toHaveBeenCalledWith(expect.objectContaining({ id: SATELLITE_LAYER_ID, source: SATELLITE_SOURCE_ID }), 'water');
  expect(layers.get(SATELLITE_LAYER_ID)?.visibility).toBe('visible');
  expect(layers.get('water')?.visibility).toBe('none');
  expect(layers.get(WEATHER_CEILING_ID)?.visibility).toBe('none');
  expect(setPaintProperty).toHaveBeenCalledWith('place-city', 'text-color', '#e2e8f0');

  // showTerrain while Satellite is visible reveals DEM relief underneath (fallback for loading/stalled tiles) while keeping av-hillshade-top hidden.
  expect(showTerrain(map)).toBe(true);
  expect(layers.get('terrain-relief')?.visibility).toBe('visible');
  expect(layers.get(WEATHER_CEILING_ID)?.visibility).toBe('none');

  // Going offline or toggling off hides satellite-raster, restores water & DEM relief, and restores Stone vector colours.
  online = false;
  setPaintProperty.mockClear();
  channel.update({ ...baseView, satelliteVisible: true, satelliteActive: false });
  expect(layers.get(SATELLITE_LAYER_ID)?.visibility).toBe('none');
  expect(layers.get('water')?.visibility).toBe('visible');
  expect(layers.get('terrain-relief')?.visibility).toBe('visible');
  expect(layers.get(WEATHER_CEILING_ID)?.visibility).toBe('visible');
  expect(setPaintProperty).toHaveBeenCalledWith('place-city', 'text-color', themeOption('stone').basemap.placeText);
});

it('resolves seasonal modes, caps seasonal maxzoom for z15+ overzoom, sanitizes /meta attribution HTML, and preserves credits at overzoom z20+', async () => {
  expect(effectiveMapTheme('stone', false)).toBe('stone');
  expect(effectiveMapTheme('stone', true)).toBe('slate');
  expect(sanitizeAttributionHtml('<img src=x onerror=alert(1)><a href="https://www.linz.govt.nz/attr" target="_blank">CC BY 4.0 LINZ</a> <a href="javascript:evil()">bad</a>'))
    .toBe('&lt;img src=x onerror=alert(1)&gt;<a href="https://www.linz.govt.nz/attr" target="_blank" rel="noopener noreferrer">CC BY 4.0 LINZ</a> &lt;a href=&quot;javascript:evil()&quot;&gt;bad&lt;/a&gt;');

  expect(parseSatelliteChoice('1')).toBe('base');
  expect(parseSatelliteChoice('auto')).toBe('auto');
  expect(parseSatelliteChoice('q1')).toBe('q1');
  expect(parseSatelliteChoice('0')).toBeNull();

  expect(resolveSatelliteMode('auto', '2026-02-15T12:00:00Z', true)).toBe('q1');
  expect(resolveSatelliteMode('auto', '2026-08-15T12:00:00Z', true)).toBe('q3');
  expect(resolveSatelliteMode('q1', '2026-08-15T12:00:00Z', true)).toBe('q1');
  expect(resolveSatelliteMode('q1', '2026-08-15T12:00:00Z', false)).toBe('base');
  expect(satelliteTileUrl('/tiles/v1/satellite/{mode}/{z}/{x}/{y}', 'q1')).toBe('/tiles/v1/satellite/q1/{z}/{x}/{y}');
  expect(satelliteTileUrl('/tiles/v1/satellite/{z}/{x}/{y}', 'q3')).toBe('/tiles/v1/satellite/q3/{z}/{x}/{y}');

  const style = compositeBasemapStyle('stone', true);
  const layers = new Map<string, { id: string }>(style.layers.map(l => [l.id, { id: l.id }]));
  const setTiles = vi.fn();
  const sources = new Map<string, { maxzoom: number; _options: { maxzoom: number; tiles: string[] }; setTiles: (tiles: string[]) => void }>();
  let styleLoadListener: (() => void) | undefined;
  const map = {
    getLayer: (id: string) => layers.get(id),
    getSource: (id: string) => sources.get(id),
    addSource: vi.fn((id: string, spec: { maxzoom: number; tiles: string[] }) => {
      const _options = { maxzoom: spec.maxzoom, tiles: [...spec.tiles] };
      const src = {
        maxzoom: spec.maxzoom,
        _options,
        setTiles: (tiles: string[]) => {
          setTiles(tiles);
          _options.tiles = tiles;
          // Mirror MapLibre RasterTileSource.load() -> extend(this, loadTileJson(this._options))
          src.maxzoom = _options.maxzoom;
        }
      };
      sources.set(id, src);
    }),
    addLayer: vi.fn((layer: { id: string }) => { layers.set(layer.id, { id: layer.id }); }),
    setLayoutProperty: vi.fn(),
    setPaintProperty: vi.fn(),
    on: vi.fn((type: string, fn: () => void) => { if (type === 'style.load') styleLoadListener = fn; }),
    off: vi.fn()
  };

  const validTime = '2026-01-20T12:00:00Z';
  const channel = new BasemapChannel(map, 'stone', {
    tiles: '/tiles/v1/satellite/{mode}/{z}/{x}/{y}',
    seasons: true,
    online: () => true,
    validTime: () => validTime
  });
  channel.update({ theme: 'stone', satelliteVisible: true, satelliteActive: true, satelliteSeason: 'auto' } as unknown as ChannelView);
  expect(map.addSource).toHaveBeenCalledWith(SATELLITE_SOURCE_ID, expect.objectContaining({ tiles: ['/tiles/v1/satellite/q1/{z}/{x}/{y}'], maxzoom: 14 }));

  // Switching from seasonal Q1 (maxzoom 14) to Clear ('base') updates both source.maxzoom and _options.maxzoom to 19,
  // and switching back to Q1 restores 14 even after setTiles re-applies _options.maxzoom.
  channel.update({ theme: 'stone', satelliteVisible: true, satelliteActive: true, satelliteSeason: 'base' } as unknown as ChannelView);
  expect(setTiles).toHaveBeenCalledWith(['/tiles/v1/satellite/base/{z}/{x}/{y}']);
  expect(sources.get(SATELLITE_SOURCE_ID)?.maxzoom).toBe(19);
  expect(sources.get(SATELLITE_SOURCE_ID)?._options.maxzoom).toBe(19);
  channel.update({ theme: 'stone', satelliteVisible: true, satelliteActive: true, satelliteSeason: 'q1' } as unknown as ChannelView);
  expect(sources.get(SATELLITE_SOURCE_ID)?.maxzoom).toBe(14);
  expect(sources.get(SATELLITE_SOURCE_ID)?._options.maxzoom).toBe(14);

  // Reinstall on style.load re-applies theme even after satellite turns off.
  sources.clear();
  channel.update({ theme: 'classic', satelliteVisible: false, satelliteActive: false } as unknown as ChannelView);
  map.setPaintProperty.mockClear();
  styleLoadListener?.();
  expect(map.setPaintProperty).toHaveBeenCalledWith('terrain-background', 'background-color', '#a8c8df');

  // Dynamic viewport × zoom × mode attribution filtering (including transient failure retry and z21 overzoom preservation).
  const testTiles = 'https://tiles-test.example/v1/satellite/{mode}/{z}/{x}/{y}';
  const origFetch = globalThis.fetch;
  let attempt = 0;
  globalThis.fetch = vi.fn(async () => {
    attempt++;
    if (attempt === 1) return new Response('error', { status: 503 });
    return new Response(JSON.stringify({
      maxZoom: 19,
      seasonalMaxZoom: 14,
      tileSize: 256,
      seasons: true,
      attribution: 'Global Base',
      sources: [
        { id: 'sentinel2-seasonal', attribution: 'Copernicus Sentinel', minZoom: 9, maxZoom: 14, seasons: ['q1', 'q2', 'q3', 'q4'] },
        { id: 'linz-nz', attribution: 'CC BY 4.0 LINZ', minZoom: 8, maxZoom: 19, bounds: [[166.2, -47.5, 178.7, -34.0]] },
        { id: 'base', attribution: 'Global Base <script>bad()</script>', minZoom: 0, maxZoom: 19 }
      ]
    }), { status: 200 });
  }) as unknown as typeof fetch;
  try {
    // First attempt fails (503) -> seasons starts false; second call retries and succeeds!
    ensureSatelliteMeta(undefined, testTiles);
    await new Promise(r => setTimeout(r, 10));
    expect(satelliteSeasonsAvailable(testTiles)).toBe(false);
    await new Promise<void>(resolve => {
      const refresh = () => {
        ensureSatelliteMeta(refresh, testTiles);
        resolve();
      };
      ensureSatelliteMeta(refresh, testTiles);
    });
    let postLoadCalls = 0;
    const postLoadRefresh = () => {
      postLoadCalls++;
      ensureSatelliteMeta(postLoadRefresh, testTiles);
    };
    postLoadRefresh();
    expect(postLoadCalls).toBe(1);
    expect(satelliteSeasonsAvailable(testTiles)).toBe(true);
    // Overzoomed to z21 over Wānaka NZ still preserves CC BY 4.0 LINZ and sanitizes script tags!
    expect(satelliteCreditsForView([168.9, -44.9, 169.4, -44.5], 21, 'base', testTiles)).toEqual([
      'CC BY 4.0 LINZ',
      'Global Base &lt;script&gt;bad()&lt;/script&gt;'
    ]);
    // Overzoomed to z17 over Armenia in Q1 seasonal mode preserves Copernicus Sentinel credit!
    expect(satelliteCreditsForView([44.4, 40.0, 45.2, 40.6], 17, 'q1', testTiles)).toEqual([
      'Copernicus Sentinel',
      'Global Base &lt;script&gt;bad()&lt;/script&gt;'
    ]);
  } finally {
    globalThis.fetch = origFetch;
  }
});

it('returns a shared promise while satellite metadata is pending and null when cached or inapplicable', async () => {
  const origFetch = globalThis.fetch;
  let resolveFetch!: (res: Response) => void;
  const fetchMock = vi.fn(() => new Promise<Response>(resolve => { resolveFetch = resolve; }));
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  try {
    // Custom template without /v1/satellite/ has no metadata endpoint -> null, 0 fetches.
    expect(ensureSatelliteMeta(undefined, 'https://custom-meta.example/tiles/{z}/{x}/{y}.jpg')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    // Two concurrent cold callers share one metadata fetch and receive the same Promise.
    const coldTiles = 'https://meta-dedup.example/v1/satellite/{mode}/{z}/{x}/{y}';
    const cb1 = vi.fn();
    const cb2 = vi.fn();
    const p1 = ensureSatelliteMeta(cb1, coldTiles);
    const p2 = ensureSatelliteMeta(cb2, coldTiles);
    expect(p1).toBeInstanceOf(Promise);
    expect(p2).toBe(p1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFetch(new Response(JSON.stringify({ maxZoom: 19, seasonalMaxZoom: 14, tileSize: 256, seasons: true, attribution: 'Base', sources: [] }), { status: 200 }));
    await p1;
    expect(cb1).toHaveBeenCalledTimes(1);
    expect(cb2).toHaveBeenCalledTimes(1);

    // Warm read returns null, makes 0 new fetches, and never invokes callback synchronously.
    const cbWarm = vi.fn();
    expect(ensureSatelliteMeta(cbWarm, coldTiles)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(cbWarm).not.toHaveBeenCalled();

    // A throwing listener never starves sibling listeners or rejects the shared promise.
    const throwTiles = 'https://meta-throw.example/v1/satellite/{mode}/{z}/{x}/{y}';
    const cbThrow = vi.fn(() => { throw new Error('boom'); });
    const cbSibling = vi.fn();
    const pThrow = ensureSatelliteMeta(cbThrow, throwTiles);
    expect(ensureSatelliteMeta(cbSibling, throwTiles)).toBe(pThrow);
    resolveFetch(new Response(JSON.stringify({ maxZoom: 19, seasonalMaxZoom: 14, tileSize: 256, seasons: true, attribution: 'Base', sources: [] }), { status: 200 }));
    await expect(pThrow).resolves.toBeUndefined();
    expect(cbThrow).toHaveBeenCalledTimes(1);
    expect(cbSibling).toHaveBeenCalledTimes(1);
    expect(ensureSatelliteMeta(undefined, throwTiles)).toBeNull();

    // A rejected fetch cleans up loading state without rejecting and retries with a fresh promise.
    const rejectTiles = 'https://meta-reject.example/v1/satellite/{mode}/{z}/{x}/{y}';
    const cbFail = vi.fn();
    let rejectFetch!: (err: unknown) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((_res, rej) => { rejectFetch = rej; }));
    const pFail = ensureSatelliteMeta(cbFail, rejectTiles);
    expect(pFail).toBeInstanceOf(Promise);
    rejectFetch(new Error('network down'));
    await expect(pFail).resolves.toBeUndefined();
    expect(cbFail).not.toHaveBeenCalled();

    const cbRetry = vi.fn();
    const pRetry = ensureSatelliteMeta(cbRetry, rejectTiles);
    expect(pRetry).toBeInstanceOf(Promise);
    expect(pRetry).not.toBe(pFail);
    resolveFetch(new Response(JSON.stringify({ maxZoom: 19, seasonalMaxZoom: 14, tileSize: 256, seasons: true, attribution: 'Base', sources: [] }), { status: 200 }));
    await expect(pRetry).resolves.toBeUndefined();
    expect(cbRetry).toHaveBeenCalledTimes(1);
    expect(ensureSatelliteMeta(undefined, rejectTiles)).toBeNull();
  } finally {
    globalThis.fetch = origFetch;
  }
});
