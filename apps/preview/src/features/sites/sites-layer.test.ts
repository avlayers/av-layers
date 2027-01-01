import { LngLatBounds, type Map } from 'maplibre-gl';
import { describe, expect, it, vi } from 'vitest';
import { pointCardValues, type PinnedBuild, type PointFrame } from '@av/client';
import { nativeMethodId } from '@av/contracts/layers';
import { STAR_CHECK_HAZARD_INPUT_MISSING } from '@av/soaring';
import { starHour } from '~tests/hour-fixture';
import { metresPerPixel } from '../map/mercator';
import type { ChannelView } from '../../channels/channel';
import { assessedHourPresentation } from '../point/point-widgets';
import { siteTileAt as tileKey } from '@av/client/sites';
import { SiteCatalog } from './site-catalog';
import { inBounds, SitesChannel, snapRadius } from './sites-layer';
import { ALOFT_M, FIT_CROSS, FIT_OFF, FIT_ON, FIT_PLAIN, siteMarksVersion, type LaunchWind } from './launch-fit';
import { hourLaunchHazard } from './site-hazards';
import { spotKey } from './saved-places';
import { traceMark } from '../../platform/trace';
import { gustReader, type GustLoad } from './launch-gust';
import { evalExpr } from '~tests/map-expression';
import { THEME_PICKER } from '../../themes/registry';

vi.mock('../../platform/trace', async original => ({ ...await original<typeof import('../../platform/trace')>(), traceMark: vi.fn() }));
vi.mock('./site-icon', () => ({ hazardDotIcon: () => ({ triangle: true }), weatherIcon: (warning: boolean) => ({ warning }), wingIcon: (ink: string, halo: string) => ({ ink, halo }), starIcon: (ink: string, halo: string) => ({ star: ink, halo }) }));

type Feature = { id: number; properties: { n?: string; s?: boolean; o?: boolean } };
type Spec = Record<string, unknown> & { data: { features: Feature[] } };

const tile = (names: string[], lat: number, lon: number, wind?: number[]) => ({ pge: { name: names, lat: names.map((_, i) => i ? 5_000 : Math.round(lat * 1e5)), lon: names.map((_, i) => i ? 0 : Math.round(lon * 1e5)), ...(wind ? { wind } : {}) } });
const bodies: Record<number, object> = {
  [tileKey(46, 7)]: tile(['Launch', 'A very long launch name that keeps going'], 46, 7, [2 << 8, 2]),
  [tileKey(46, 13)]: tile(['Neighbour'], 46, 13)
};

function fakeMap() {
  const layers: Record<string, Partial<Spec>> = {}, sources: Record<string, Spec & { updateData: ReturnType<typeof vi.fn> }> = {}, handlers: Record<string, (() => void)[]> = {};
  const map = {
    layers, sources, canvas: { style: { cursor: '' } }, zoom: 9, lon: 7,
    on: vi.fn((event: string, ...rest: unknown[]) => { (handlers[event] ??= []).push(rest.at(-1) as () => void); }),
    off: vi.fn((event: string, ...rest: unknown[]) => { handlers[event] = (handlers[event] ?? []).filter(handler => handler !== rest.at(-1)); }),
    fire: (event: string) => [...handlers[event] ?? []].forEach(handler => handler()),
    getZoom: () => map.zoom, styled: true,
    getCenter: () => ({ lat: 46, lng: map.lon }),
    getBounds: () => ({ getWest: () => map.lon - 0.5, getEast: () => map.lon + 0.5, getSouth: () => 45.8, getNorth: () => 46.2 }),
    getLayer: (id: string) => layers[id], getSource: (id: string) => sources[id],
    addSource: vi.fn((id: string, spec: Spec) => { if (!map.styled) throw new Error('Style is not done loading'); sources[id] = { ...spec, updateData: vi.fn() }; }),
    addLayer: vi.fn((spec: { id: string }, before?: string) => { layers[spec.id] = { ...spec, before }; }),
    removeLayer: vi.fn((id: string) => { delete layers[id]; }), removeSource: vi.fn((id: string) => { delete sources[id]; }),
    setPaintProperty: vi.fn(), setLayoutProperty: vi.fn(), setFilter: vi.fn((id: string, filter: unknown) => { layers[id]!.filter = filter; }),
    states: {} as Record<number, unknown>, hazards: {} as Record<number, unknown>, getFeatureState: ({ id }: { id: number }) => ({ fit: map.states[id], hazard: map.hazards[id] }), setFeatureState: vi.fn(({ id }: { id: number }, state: { fit?: number; hazard?: string }) => { if (state.fit !== undefined) map.states[id] = state.fit; if (state.hazard !== undefined) map.hazards[id] = state.hazard; }),
    images: {} as Record<string, unknown>, addImage: vi.fn((id: string, image: unknown) => { map.images[id] = image; }), updateImage: vi.fn((id: string, image: unknown) => { map.images[id] = image; }),
    hasImage: (id: string) => id in map.images, removeImage: (id: string) => { delete map.images[id]; },
    getCanvas: () => map.canvas
  };
  return map;
}

const view = (overrides: Partial<ChannelView> = {}) => ({ theme: 'stone', peeking: false, ...overrides }) as ChannelView;
const settle = () => new Promise(resolve => setTimeout(resolve));

async function rested() {
  const map = fakeMap();
  const fetcher = vi.fn((url: string) => {
    const body = bodies[Number(/(\d+)\.json$/.exec(url)![1])];
    return body ? Promise.resolve(body) : Promise.reject(new Error('missing'));
  });
  const channel = new SitesChannel(map as unknown as Map, view(), new SiteCatalog(fetcher));
  await settle();
  return { map, channel, fetcher };
}

describe('snapRadius', () => {
  it('caps the pixel radius at 2 km and turns off below z8', () => {
    expect(snapRadius(46, 7.9, 24)).toBe(0);
    expect(snapRadius(46, 8, 24)).toBe(2_000);
    expect(snapRadius(46, 13, 24)).toBeCloseTo(24 * metresPerPixel(46, 13), 6);
    expect(snapRadius(46, 13, 36)).toBeCloseTo(snapRadius(46, 13, 24) * 1.5, 6);
  });
});

describe('inBounds', () => {
  it('matches MapLibre LngLatBounds.contains across west <= east, west > east, boundaries, and NaN', () => {
    const standard = { west: 6.5, east: 7.5, south: 45.8, north: 46.2 };
    const standardMl = new LngLatBounds([standard.west, standard.south], [standard.east, standard.north]);
    for (const [lon, lat, expected] of [
      [7, 46, true],
      [6.5, 45.8, true],
      [7.5, 46.2, true],
      [6.49, 46, false],
      [7.51, 46, false],
      [7, 45.79, false],
      [7, 46.21, false]
    ] as const) {
      expect(inBounds(standard, lon, lat)).toBe(expected);
      expect(inBounds(standard, lon, lat)).toBe(standardMl.contains([lon, lat]));
    }

    const inverted = { west: 170, east: -170, south: -45, north: -35 };
    const invertedMl = new LngLatBounds([inverted.west, inverted.south], [inverted.east, inverted.north]);
    for (const [lon, lat, expected] of [
      [0, -40, true],
      [170, -45, true],
      [-170, -35, true],
      [175, -40, false],
      [-175, -40, false],
      [0, -46, false]
    ] as const) {
      expect(inBounds(inverted, lon, lat)).toBe(expected);
      expect(inBounds(inverted, lon, lat)).toBe(invertedMl.contains([lon, lat]));
    }

    expect(inBounds(standard, Number.NaN, 46)).toBe(false);
    expect(inBounds(standard, 7, Number.NaN)).toBe(false);
    expect(inBounds({ ...standard, west: Number.NaN }, 7, 46)).toBe(false);
    expect(inBounds({ ...standard, south: Number.NaN }, 7, 46)).toBe(false);
  });
});

describe('SitesChannel', () => {
  it('loads nothing below z5', async () => {
    const map = fakeMap();
    map.zoom = 4;
    const fetcher = vi.fn(() => Promise.resolve({}));
    new SitesChannel(map as unknown as Map, view(), new SiteCatalog(fetcher));
    map.fire('moveend');
    await settle();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('draws tiles that arrived before the style once it loads', async () => {
    const map = fakeMap();
    map.styled = false;
    new SitesChannel(map as unknown as Map, view(), new SiteCatalog(url => Promise.resolve(bodies[Number(/(\d+)\.json$/.exec(url)![1])] ?? {})));
    await settle();
    expect(map.layers['av-sites-dot']).toBeUndefined();
    map.styled = true;
    map.fire('style.load');
    expect(map.sources['av-sites']!.data.features).toHaveLength(2);
  });

  it('tells a Check launch from a Plain one below z10 in every theme, after a theme change and when saved (#1985)', async () => {
    const { map, channel } = await rested();
    // The paint MapLibre would draw: the installed layer, then any later setPaintProperty.
    const paint = (layer: string, prop: string) => map.setPaintProperty.mock.calls.findLast(([id, key]) => id === layer && key === prop)?.[2]
      ?? (map.layers[layer]!.paint as Record<string, unknown>)[prop];
    const mark = (zoom: number, fit: number, saved: boolean, hazard = 'clear') => {
      const props = saved ? { s: true } : {}, state = { fit, hazard }, draws = (layer: string) => {
        const { minzoom = 0, maxzoom = 24, filter = true } = map.layers[layer] as { minzoom?: number; maxzoom?: number; filter?: unknown };
        return zoom >= minzoom && zoom < maxzoom && Boolean(evalExpr(filter, zoom, props, state));
      };
      const ring = draws('av-sites-disc') && Number(evalExpr(paint('av-sites-disc', 'circle-stroke-opacity'), zoom, props, state)) > 0
        ? [evalExpr(paint('av-sites-disc', 'circle-stroke-color'), zoom, props, state), evalExpr(paint('av-sites-disc', 'circle-stroke-width'), zoom, props, state)] : null;
      const dot = draws('av-sites-dot') && Number(evalExpr(paint('av-sites-dot', 'circle-stroke-opacity'), zoom, props, state)) > 0
        ? ['circle-color', 'circle-stroke-color', 'circle-stroke-width'].map(prop => evalExpr(paint('av-sites-dot', prop), zoom, props, state)) : null;
      return { dot, ring };
    };
    for (const { id } of [...THEME_PICKER, THEME_PICKER[0]]) {
      channel.update(view({ theme: id }));
      for (const zoom of [6, 7, 8, 9.9]) for (const saved of [false, true]) {
        const check = mark(zoom, FIT_CROSS, saved), plain = mark(zoom, FIT_PLAIN, saved);
        expect(check, `${id} z${zoom}${saved ? ' saved' : ''}`).not.toEqual(plain);
        // Wider, not only greener: the ring is told apart without colour.
        if (saved) expect(check.ring?.[1]).toBeGreaterThan(1.5);
        else expect(check.dot![2]).toBeGreaterThan(plain.dot![2] as number);
        expect(plain.ring).toBeNull();
        // A hazard or missing weather hides the ring and the dot: the red triangle and grey ring stay the strongest marks.
        for (const hazard of ['hazard', 'unknown']) expect(mark(zoom, FIT_CROSS, saved, hazard)).toEqual({ dot: null, ring: null });
      }
    }
  });

  it('draws a first tile of 100 launches without looking any up, all kept as tile launches (#2088)', async () => {
    const map = fakeMap();
    const names = Array.from({ length: 100 }, (_, i) => `Launch ${i}`);
    const body = { pge: { name: names, lat: names.map((_, i) => i ? 10 : 4_600_000), lon: names.map((_, i) => i ? 10 : 700_000) } };
    const catalog = new SiteCatalog(url => Promise.resolve(Number(/(\d+)\.json$/.exec(url)![1]) === tileKey(46, 7) ? body : {}));
    const launchAt = vi.spyOn(catalog, 'launchAt');
    const channel = new SitesChannel(map as unknown as Map, view(), catalog);
    await settle();
    expect(launchAt).not.toHaveBeenCalled();
    expect(map.sources['av-sites']!.data.features).toHaveLength(100);
    // Unstarring a starred tile launch keeps it on the map: it counts as coming from a tile.
    channel.setSaved([{ name: 'Launch 99', lat: 46.0099, lon: 7.0099 }]);
    channel.setSaved([]);
    expect(map.sources['av-sites']!.updateData).toHaveBeenLastCalledWith({
      update: [{ id: 99, removeAllProperties: true, addOrUpdateProperties: [{ key: 'n', value: 'Launch 99' }] }]
    });
  });

  it('draws the tiles around a rested view as dots and truncated names', async () => {
    const { map } = await rested();
    expect(map.layers['av-sites-dot']).toMatchObject({ minzoom: 6, maxzoom: 11 });
    expect(map.layers['av-sites-icon']).toMatchObject({ minzoom: 10 });
    expect(map.layers['av-sites-hazard']).toMatchObject({
      minzoom: 6,
      layout: expect.objectContaining({ 'icon-image': ['step', ['zoom'], 'av-sites-hazard-dot', 10, 'av-sites-hazard'] })
    });
    expect(map.layers['av-sites-weather-dot']).toMatchObject({
      minzoom: 6, maxzoom: 10,
      paint: expect.objectContaining({ 'circle-opacity': 0, 'circle-stroke-opacity': ['case', ['==', ['coalesce', ['feature-state', 'hazard'], 'clear'], 'unknown'], 1, 0] })
    });
    expect(map.images['av-sites-hazard-dot']).toEqual({ triangle: true });
    expect(map.images['av-site-wing']).toEqual({ ink: '#c2410c', halo: 'rgba(250, 248, 244, 0.90)' });
    expect(map.layers['av-sites-label']).toMatchObject({ minzoom: 11 });
    expect(map.sources['av-sites']!.data.features.map(feature => feature.properties.n)).toEqual(['Launch', 'A very long launch name tha…']);
    expect(map.sources['av-sites']!.attribution).toMatch(/ParaglidingEarth.*OpenStreetMap/);
  });

  it('preserves restriction suffixes when shortening labels and withholds green fit on no-PG launches while keeping them snappable', async () => {
    vi.useFakeTimers();
    const map = fakeMap(), key = {};
    const names = [
      'Yosemite (Glacier point) (no PG)',
      'Dog Mt Coliumbia River Gorge (Closed)',
      'Very Long Launch Site Name [closed]',
      'Yosemite (Glacier point) (no PG)   ',
      'Fort Funston          (no PG)',
      'Geiranger, Trøstenibba (om Dalsnibba er stengt)',
      'Launch (this is a very long closed notice)',
      'Rainbow Mountain (Alpine Meadows)',
      'Very Long Launch Site Name (no PG',
      '(this launch is permanently closed)'
    ];
    const restrictedTile = tile(names, 46, 7, names.map(() => 2 << 8));
    const build = gustBuild();
    const samples = vi.fn(async (_build, request) => ({
      points: request.points.map((_point: unknown, index: number) => ({
        index,
        sample: { frames: [{ id: 'f1', layers: { ...clearLayers, 'wind-gust-10m': { status: 'valid', value: 5 } } }] }
      }))
    }));
    const wind: LaunchWind = { key, buildId: 'b1', frame: 'f1', validMs: 1_000, sample: () => ({ mps: 4, fromDeg: 180 }) };
    const channel = new SitesChannel(
      map as unknown as Map,
      view({ windVisible: true }),
      new SiteCatalog(async url => Number(/(\d+)\.json$/.exec(url)![1]) === tileKey(46, 7) ? restrictedTile : {}),
      24, () => {}, () => wind,
      { api: { samples } as never, current: () => ({ build, frame: 'f1' }) }
    );
    try {
      await vi.advanceTimersByTimeAsync(601);
      const labels = map.sources['av-sites']!.data.features.map(feature => feature.properties.n);
      expect(labels).toEqual([
        'Yosemite (Glacier p… (no PG)',
        'Dog Mt Coliumbia R… (Closed)',
        'Very Long Launch S… [closed]',
        'Yosemite (Glacier p… (no PG)',
        'Fort Funston (no PG)',
        'Geiranger, Trøstenibba (om…',
        'Launch (this is a very long…',
        'Rainbow Mountain (Alpine Me…',
        'Very Long Launch Site Name…',
        '(this launch is permanently…'
      ]);
      for (const label of labels) expect(label!.length).toBeLessThanOrEqual(28);
      // Yosemite (no PG) has wind stripped on decode and never receives FIT_ON or FIT_CROSS, yet remains snappable.
      expect(map.states[0]).toBeUndefined();
      expect(channel.marksFor().mark({ lat: 46, lon: 7 })).toBe(FIT_PLAIN);
      expect(channel.snap({ lat: 46, lon: 7 }, 10)).toEqual({ name: 'Yosemite (Glacier point) (no PG)', lat: 46, lon: 7 });
    } finally {
      channel.destroy();
      vi.useRealTimers();
    }
  });

  it('adds only the new tile after a pan, and asks for nothing when the view is unchanged', async () => {
    const { map, fetcher } = await rested();
    const requested = fetcher.mock.calls.length;
    map.fire('moveend');
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(requested);
    map.lon = 13;
    map.fire('moveend');
    await settle();
    const added = map.sources['av-sites']!.updateData.mock.calls.map(([diff]) => (diff as { add: Feature[] }).add);
    expect(added).toHaveLength(1);
    expect(added[0]!.map(feature => [feature.id, feature.properties.n])).toEqual([[2, 'Neighbour']]);
  });

  it('asks again for a failed tile on retry without a pan, once per failure for a live answer (#2002)', async () => {
    const map = fakeMap(), down = new Set([tileKey(46, 7)]);
    const fetcher = vi.fn((url: string) => {
      const key = Number(/(\d+)\.json$/.exec(url)![1]), body = bodies[key];
      return body && !down.has(key) ? Promise.resolve(body) : Promise.reject(new Error('offline'));
    });
    const channel = new SitesChannel(map as unknown as Map, view(), new SiteCatalog(fetcher));
    await settle();
    const opened = fetcher.mock.calls.length, drawn = () => {
      const source = map.sources['av-sites'];
      return (source?.data.features.length ?? 0) + (source?.updateData.mock.calls.flatMap(([diff]) => (diff as { add?: Feature[] }).add ?? []).length ?? 0);
    };
    expect(drawn()).toBe(0);
    channel.retry(true);
    await settle();
    expect(fetcher.mock.calls.length - opened).toBe(1);
    // That retry failed too: later live answers ask nothing until the link returns.
    channel.retry(true);
    await settle();
    expect(fetcher.mock.calls.length - opened).toBe(1);
    down.clear();
    channel.retry();
    await settle();
    expect(fetcher.mock.calls.length - opened).toBe(2);
    expect(drawn()).toBe(2);
    // Nothing failed: no request.
    channel.retry(); channel.retry(true);
    await settle();
    expect(fetcher.mock.calls.length - opened).toBe(2);
  });

  it('snaps a nearby click at z8 and above to the launch', async () => {
    const { channel } = await rested();
    expect(channel.snap({ lat: 46.005, lon: 7.0 }, 10)).toEqual({ name: 'Launch', lat: 46, lon: 7, wind: 512 });
    expect(channel.snap({ lat: 46.005, lon: 7.0 }, 7)).toBeNull();
    expect(channel.snap({ lat: 46.005, lon: 7.0 }, 16)).toBeNull();
  });

  it('with launches off draws and snaps saved places only, through a style reload', async () => {
    const map = fakeMap(), catalog = new SiteCatalog(url => Promise.resolve(bodies[Number(/(\d+)\.json$/.exec(url)![1])] ?? {}));
    const saved = [{ name: 'My ridge', lat: 46.1, lon: 7.1, own: true as const }];
    catalog.setSaved(saved);
    const channel = new SitesChannel(map as unknown as Map, view(), catalog);
    channel.setSaved(saved);
    await settle();
    const SAVED = ['==', ['get', 's'], true];
    channel.update(view({ sitesVisible: false }));
    const filtered = map.setFilter.mock.calls.length;
    expect(map.setFilter).not.toHaveBeenCalledWith('av-sites-star', expect.anything());
    expect(map.layers['av-sites-icon']!.filter).toEqual(['all', ['!=', ['get', 'o'], true], SAVED]);
    const DISC = ['any', SAVED, ['>=', ['zoom'], 10]];
    expect(map.layers['av-sites-disc']!.filter).toEqual(['all', DISC, SAVED]);
    expect(map.layers['av-sites-star']!.filter).toEqual(SAVED);
    expect(channel.snap({ lat: 46.005, lon: 7.0 }, 10)).toBeNull();
    expect(channel.snap({ lat: 46.1, lon: 7.1 }, 10)).toMatchObject({ name: 'My ridge' });
    expect(channel.launch({ lat: 46.0, lon: 7.0 }, 2_000)).toBeNull();
    expect(channel.launch({ lat: 46.1, lon: 7.1 }, 2_000)).toMatchObject({ name: 'My ridge' });
    channel.update(view({ sitesVisible: false }));
    expect(map.setFilter.mock.calls.length).toBe(filtered);
    for (const id of Object.keys(map.layers)) delete map.layers[id];
    map.fire('style.load');
    expect(map.layers['av-sites-label']!.filter).toEqual(['all', ['has', 'n'], SAVED]);
    expect(map.layers['av-sites-hazard']!.filter).toEqual(SAVED);
    channel.update(view());
    expect(map.layers['av-sites-disc']!.filter).toEqual(DISC);
    expect(map.layers['av-sites-dot']!.filter).toEqual(['!=', ['get', 's'], true]);
    expect(channel.snap({ lat: 46.005, lon: 7.0 }, 10)).toMatchObject({ name: 'Launch' });
    expect(channel.launch({ lat: 46.0, lon: 7.0 }, 2_000)).toMatchObject({ name: 'Launch' });
  });

  it('hides and stops snapping while peeking, and repaints on a theme change', async () => {
    const { map, channel } = await rested();
    channel.update(view({ peeking: true }));
    expect(map.setLayoutProperty).toHaveBeenCalledWith('av-sites-dot', 'visibility', 'none');
    expect(channel.snap({ lat: 46.0, lon: 7.0 }, 10)).toBeNull();
    channel.update(view({ peeking: true }));
    expect(map.setLayoutProperty).toHaveBeenCalledTimes(12);
    channel.update(view({ theme: 'slate', peeking: false }));
    expect(map.setPaintProperty).toHaveBeenCalledWith('av-sites-dot', 'circle-color', expect.arrayContaining(['#fbbf24']));
    expect(map.images['av-site-wing']).toMatchObject({ ink: '#fbbf24' });
    expect(map.images['av-site-star']).toMatchObject({ star: '#fbbf24' });
  });

  it('loads the tile of a wanted point away from the view and reports each arrival', async () => {
    const map = fakeMap(), fetcher = vi.fn(() => Promise.resolve({})), onSites = vi.fn();
    const channel = new SitesChannel(map as unknown as Map, view(), new SiteCatalog(fetcher), 24, onSites);
    await settle();
    const before = fetcher.mock.calls.length, arrived = onSites.mock.calls.length;
    channel.want({ lat: 40.4735, lon: -111.893 });
    await settle();
    expect(fetcher.mock.calls.slice(before)).toEqual([[expect.stringContaining(`/${tileKey(40.4735, -111.893)}.json`)]]);
    expect(onSites).toHaveBeenCalledTimes(arrived + 1);
  });

  it('marks launches by how they suit the wind on screen, keeps the marks through a style reload, and clears them with the wind off', async () => {
    const map = fakeMap(), key = {};
    let wind: LaunchWind | null = { key, frame: 'f1', validMs: 1_000, sample: () => ({ mps: 4, fromDeg: 180 }) };
    const channel = new SitesChannel(map as unknown as Map, view({ windVisible: true }), new SiteCatalog(url => Promise.resolve(bodies[Number(/(\d+)\.json$/.exec(url)![1])] ?? {})), 24, () => {}, () => wind);
    await settle();
    expect(map.states).toEqual({ 0: FIT_PLAIN, 1: FIT_OFF });
    delete map.layers['av-sites-dot']; delete map.sources['av-sites']; map.states = {};
    map.fire('style.load');
    expect(map.states).toEqual({ 0: FIT_PLAIN, 1: FIT_OFF });
    wind = { key, frame: 'f2', validMs: 2_000, sample: () => ({ mps: 4, fromDeg: 0 }) };
    channel.refit();
    expect(map.states).toEqual({ 0: FIT_OFF, 1: FIT_PLAIN });
    // Zoomed out to z6 the dots still show the fit; below it every launch is plain.
    map.zoom = 6; map.fire('moveend');
    expect(map.states).toEqual({ 0: FIT_OFF, 1: FIT_PLAIN });
    map.zoom = 5.9; map.fire('moveend');
    expect(map.states).toEqual({ 0: 0, 1: 0 });
    map.zoom = 9; map.fire('moveend');
    channel.update(view({ windVisible: false }));
    expect(map.states).toEqual({ 0: 0, 1: 0 });
  });

  it('gives launch search the marks the map shows, off ones faded as on the map, with their hour', async () => {
    const map = fakeMap(), key = {}, first = { lat: 46, lon: 7 }, second = { lat: 46.05, lon: 7 };
    let aloft = false, wind: LaunchWind | null = { key, frame: 'f1', validMs: 1_000, sample: (_lat, _lon, height) => height === 'surface' || aloft ? { mps: 4, fromDeg: 180 } : null };
    const channel = new SitesChannel(map as unknown as Map, view({ windVisible: true }), new SiteCatalog(url => Promise.resolve(bodies[Number(/(\d+)\.json$/.exec(url)![1])] ?? {})), 24, () => {}, () => wind);
    await settle();
    // Without the wind aloft a good launch gets no green verdict; the off one is off in search too.
    let marks = channel.marksFor();
    expect([marks.validMs, marks.mark(first), marks.mark(second), marks.mark({ lat: 1, lon: 1 })]).toEqual([1_000, FIT_PLAIN, FIT_OFF, FIT_PLAIN]);
    expect(marks.mark(second)).toBe(map.states[1]);
    // Wind aloft alone cannot promote an unread gust.
    const version = siteMarksVersion.value;
    aloft = true; channel.refit();
    expect(siteMarksVersion.value).toBe(version);
    expect(channel.marksFor().mark(first)).toBe(FIT_PLAIN);
    // A new hour without verdicts clears the marks to plain, on the map and in search, under the new hour.
    wind = { key, frame: 'f2', validMs: 2_000, sample: () => null };
    channel.refit();
    marks = channel.marksFor();
    expect([marks.validMs, marks.mark(first), map.states[0]]).toEqual([2_000, FIT_PLAIN, FIT_PLAIN]);
    // Once it has verdicts, the new hour replaces them and tells an open list.
    const before = siteMarksVersion.value;
    wind = { key, frame: 'f3', validMs: 3_000, sample: () => ({ mps: 4, fromDeg: 0 }) };
    channel.refit();
    expect(siteMarksVersion.value).toBeGreaterThan(before);
    marks = channel.marksFor();
    expect([marks.validMs, marks.mark(first), marks.mark(second)]).toEqual([3_000, FIT_OFF, FIT_PLAIN]);
    channel.update(view({ windVisible: false }));
    marks = channel.marksFor();
    expect([marks.validMs, marks.mark(first)]).toEqual([NaN, FIT_PLAIN]);
    // Already plain: no change to announce.
    const quiet = siteMarksVersion.value;
    channel.refit();
    expect(siteMarksVersion.value).toBe(quiet);
  });

  it('never promotes an east launch to FIT_CROSS without aloft, and marks lee FIT_OFF with the gust still missing', async () => {
    const map = fakeMap(), key = {}, east = { lat: 46, lon: 7 };
    const eastTile = tile(['East'], 46, 7, [2 << 2 | 2 << 4 | 2 << 6]);
    let frame = 'f1', aloft: { mps: number; fromDeg: number } | null = null;
    const wind = (): LaunchWind => ({ key, frame, validMs: 1_000, sample: (_lat, _lon, height) => height === 'surface' ? { mps: 8 / 3.6, fromDeg: 90 } : aloft });
    const channel = new SitesChannel(map as unknown as Map, view({ windVisible: true }), new SiteCatalog(async url => Number(/(\d+)\.json$/.exec(url)![1]) === tileKey(46, 7) ? eastTile : {}), 24, () => {}, wind);
    await settle();
    expect([map.states[0], channel.marksFor().mark(east)]).toEqual([FIT_PLAIN, FIT_PLAIN]);
    aloft = { mps: 28 / 3.6, fromDeg: 270 }; channel.refit();
    expect([map.states[0], channel.marksFor().mark(east)]).toEqual([FIT_OFF, FIT_OFF]);
    frame = 'f2'; aloft = { mps: 28 / 3.6, fromDeg: 90 }; channel.refit();
    expect([map.states[0], channel.marksFor().mark(east)]).toEqual([FIT_PLAIN, FIT_PLAIN]);
    channel.destroy();
  });

  it('writes only changed fits as the direction changes', async () => {
    const map = fakeMap(), key = {};
    const hour = (frame: string, fromDeg: number): LaunchWind => ({ key, frame, validMs: 0, sample: () => ({ mps: 4, fromDeg }) });
    let wind = hour('f1', 180);
    const channel = new SitesChannel(map as unknown as Map, view({ windVisible: true }), new SiteCatalog(url => Promise.resolve(bodies[Number(/(\d+)\.json$/.exec(url)![1])] ?? {})), 24, () => {}, () => wind);
    await settle();
    expect(map.states[0]).toBe(FIT_PLAIN);
    for (const [frame, fromDeg] of [['f2', 190], ['f3', 0], ['f4', 180]] as const) {
      map.setFeatureState.mockClear();
      wind = hour(frame, fromDeg);
      channel.refit();
      const written = map.setFeatureState.mock.calls.filter(([{ id }]) => id === 0).map(([, state]) => state.fit);
      expect(written).toEqual(frame === 'f2' ? [] : [fromDeg === 0 ? FIT_OFF : FIT_PLAIN]);
    }
    expect(map.states).toEqual({ 0: FIT_PLAIN, 1: FIT_OFF });
  });

  it('stays through clear and leaves the map on destroy', async () => {
    const { map, channel } = await rested();
    channel.clear();
    expect(map.layers['av-sites-dot']).toBeDefined();
    channel.destroy();
    expect(map.layers).toEqual({});
    expect(map.sources).toEqual({});
    expect(map.images).toEqual({});
  });

  it('draws saved places as stars at every zoom, snaps to them below z8, and updates on rename, wind and unstar', async () => {
    const map = fakeMap();
    map.zoom = 4;
    const fetcher = vi.fn((url: string) => {
      const body = bodies[Number(/(\d+)\.json$/.exec(url)![1])];
      return body ? Promise.resolve(body) : Promise.reject(new Error('missing'));
    });
    const catalog = new SiteCatalog(fetcher);
    const saved = [{ name: 'My ridge', lat: 46.1, lon: 7.1, own: true as const }];
    catalog.setSaved(saved);
    const wind: LaunchWind = { key: {}, frame: 'f1', validMs: 1_000, sample: () => ({ mps: 4, fromDeg: 180 }) };
    const channel = new SitesChannel(map as unknown as Map, view({ windVisible: true }), catalog, 24, () => {}, () => wind);
    channel.setSaved(saved);
    // Installed from saved places alone before any tiles load (z4 < z5).
    expect(fetcher).not.toHaveBeenCalled();
    expect(map.layers['av-sites-star']).toBeDefined();
    expect(map.layers['av-sites-badge']).toMatchObject({ minzoom: 6 });
    expect(map.sources['av-sites']!.data.features).toMatchObject([{ id: 0, properties: { n: 'My ridge', s: true, o: true } }]);
    // Snaps at z4 within 2 km, and not across the pixel radius (~160 km at z4).
    expect(channel.snap({ lat: 46.11, lon: 7.1 }, 4)?.name).toBe('My ridge');
    expect(channel.snap({ lat: 46.2, lon: 7.1 }, 4)).toBeNull();
    // Renaming and adding terrain-estimated wind updates feature properties and computes wind fit at z6+.
    map.zoom = 9;
    const updated = [{ name: 'North ridge', lat: 46.1, lon: 7.1, own: true as const, wind: 1 << 6 | 2 << 8 | 1 << 10 }];
    catalog.setSaved(updated);
    channel.setSaved(updated);
    expect(map.sources['av-sites']!.updateData).toHaveBeenLastCalledWith({
      update: [{ id: 0, removeAllProperties: true, addOrUpdateProperties: [{ key: 'n', value: 'North ridge' }, { key: 's', value: true }, { key: 'o', value: true }] }]
    });
    expect(map.states[0]).toBe(FIT_PLAIN);
    // Unstarring removes a custom saved point from the source.
    catalog.setSaved([]);
    channel.setSaved([]);
    expect(map.sources['av-sites']!.updateData).toHaveBeenLastCalledWith({ remove: [0] });
  });

  it('marks a loaded launch saved without deleting it on unstar, and upgrades a saved launch when its tile arrives', async () => {
    const { map, channel } = await rested();
    // Star the loaded launch at (46, 7), feature id 0.
    channel.setSaved([{ name: 'Launch', lat: 46, lon: 7 }]);
    expect(map.sources['av-sites']!.updateData).toHaveBeenLastCalledWith({
      update: [{ id: 0, removeAllProperties: true, addOrUpdateProperties: [{ key: 'n', value: 'Launch' }, { key: 's', value: true }] }]
    });
    // Unstarring strips `s` instead of removing the tile feature.
    channel.setSaved([]);
    expect(map.sources['av-sites']!.updateData).toHaveBeenLastCalledWith({
      update: [{ id: 0, removeAllProperties: true, addOrUpdateProperties: [{ key: 'n', value: 'Launch' }] }]
    });
  });

  it('keeps the saved name on the star when the tile row has none, including a rename', async () => {
    const map = fakeMap();
    const key = tileKey(46.1, 7.1);
    const catalog = new SiteCatalog(url => Promise.resolve(Number(/(\d+)\.json$/.exec(url)?.[1]) === key ? tile([''], 46.1, 7.1) : {}));
    const channel = new SitesChannel(map as unknown as Map, view(), catalog, 24, () => {}, () => null);
    const saved = [{ name: 'My ridge', lat: 46.1, lon: 7.1, own: true as const }];
    catalog.setSaved(saved);
    channel.setSaved(saved);
    channel.want({ lat: 46.1, lon: 7.1 });
    await settle();
    expect(map.sources['av-sites']!.updateData).toHaveBeenLastCalledWith({
      update: [{ id: 0, removeAllProperties: true, addOrUpdateProperties: [{ key: 'n', value: 'My ridge' }, { key: 's', value: true }, { key: 'o', value: true }] }]
    });
    const renamed = [{ name: 'North ridge', lat: 46.1, lon: 7.1, own: true as const }];
    catalog.setSaved(renamed);
    channel.setSaved(renamed);
    expect(map.sources['av-sites']!.updateData).toHaveBeenLastCalledWith({
      update: [{ id: 0, removeAllProperties: true, addOrUpdateProperties: [{ key: 'n', value: 'North ridge' }, { key: 's', value: true }, { key: 'o', value: true }] }]
    });
    expect(channel.snap({ lat: 46.1, lon: 7.1 }, 9)?.name).toBe('North ridge');
  });

  it('populates 2D av-sites for tiles pre-loaded by 3D view via SiteCatalog.loadTile without duplicate fetches and exposes savedSites()', async () => {
    const fetcher = vi.fn((url: string) => {
      const body = bodies[Number(/(\d+)\.json$/.exec(url)![1])];
      return body ? Promise.resolve(body) : Promise.reject(new Error('missing'));
    });
    const catalog = new SiteCatalog(fetcher);
    // Pre-load tile (46, 7) as 3D view does before 2D SitesChannel requests it.
    await catalog.loadTile(tileKey(46, 7));
    catalog.setSaved([
      { name: 'Launch', lat: 46, lon: 7 },
      { name: 'Custom LZ', lat: 46.02, lon: 7.02, own: true }
    ]);
    expect(catalog.savedSites()).toEqual([
      { name: 'Launch', lat: 46, lon: 7, wind: 512 },
      { name: 'Custom LZ', lat: 46.02, lon: 7.02, own: true }
    ]);
    const callsAfter3D = fetcher.mock.calls.filter(([u]) => u.includes(`/${tileKey(46, 7)}.json`)).length;
    expect(callsAfter3D).toBe(1);

    const map = fakeMap();
    const channel = new SitesChannel(map as unknown as Map, view(), catalog);
    await settle();
    expect(map.sources['av-sites']!.data.features.map(f => f.properties.n)).toEqual(['Launch', 'A very long launch name tha…', 'Custom LZ']);
    expect(fetcher.mock.calls.filter(([u]) => u.includes(`/${tileKey(46, 7)}.json`))).toHaveLength(1);

    // Pre-load neighbour tile (46, 13) in 3D while 2D is open at lon=7, then pan 2D to lon=13.
    await catalog.loadTile(tileKey(46, 13));
    map.lon = 13;
    map.fire('moveend');
    await settle();
    const added = map.sources['av-sites']!.updateData.mock.calls.map(([diff]) => (diff as { add: Feature[] }).add);
    expect(added).toHaveLength(1);
    expect(added[0]!.map(f => f.properties.n)).toEqual(['Neighbour']);
    expect(fetcher.mock.calls.filter(([u]) => u.includes(`/${tileKey(46, 13)}.json`))).toHaveLength(1);
    channel.destroy();
  });

  it('maps HourAssessment states through single-owner hourLaunchHazard including unavailable frames', () => {
    expect(hourLaunchHazard(null)).toEqual({ mark: 'unknown', caution: false });
    expect(hourLaunchHazard({
      status: 'unavailable',
      stars: null,
      text: 'Unavailable',
      limit: null,
      factor: null,
      hazards: [],
      cautions: [],
      advisories: [],
      missing: [],
      windChecks: 'read',
      hazardInputs: 'read',
      boundaryIncomplete: false,
      rain: { state: 'dry', mmPerHour: 0 }
    } as never)).toEqual({ mark: 'unknown', caution: false });
    expect(hourLaunchHazard({
      status: 'valid',
      stars: 4,
      text: '4★',
      limit: null,
      factor: null,
      hazards: [],
      cautions: [{ id: 'gusts', severity: 'caution' }],
      advisories: [],
      missing: [],
      windChecks: 'read',
      hazardInputs: 'read',
      boundaryIncomplete: false,
      rain: { state: 'dry', mmPerHour: 0 }
    } as never)).toEqual({ mark: 'clear', caution: true });
  });
});


it('replaces an on-wind mark with a rain warning and drops it on scrub', async () => {
  vi.useFakeTimers();
  const map = fakeMap(), site = { lat: 46, lon: 7 };
  const build = { manifest: { buildId: 'b1', layers: ['star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'cape-jkg'], descriptors: { maxSampleValues: 256, layers: {} }, frames: [{ id: 'f1', validTime: '2026-12-08T12:00:00Z' }, { id: 'f2', validTime: '2026-12-08T13:00:00Z' }] } } as unknown as import('@av/client').PinnedBuild;
  let frame = 'f1';
  const samples = vi.fn(async (_build, request) => ({ points: request.points.map((_point: unknown, index: number) => ({ index, sample: { frames: [{ id: request.frames[0], layers: { 'precip-rate': { status: 'valid', value: 10 }, 'wind-gust-10m': { status: 'valid', value: 5 } } }] } })) }));
  let wind: LaunchWind = { key: {}, buildId: 'b1', frame: 'f1', validMs: Date.parse(build.manifest.frames[0]!.validTime), sample: () => ({ mps: 4, fromDeg: 180 }) };
  const channel = new SitesChannel(map as unknown as Map, view({ windVisible: true }), new SiteCatalog(async url => bodies[Number(/(\d+)\.json$/.exec(url)![1])]), 24, () => {}, () => wind,
    { api: { samples } as never, current: () => ({ build, frame }) });
  try {
    await vi.advanceTimersByTimeAsync(601);
    expect(channel.marksFor().mark(site)).toBe(FIT_PLAIN);
    expect(map.states[0]).toBe(FIT_PLAIN);
    const marks = channel.marksFor();
    expect(marks.hazard(site)).toBe('hazard');
    expect(marks.wind(site)).toEqual({ mps: 4, fromDeg: 180, gustMps: 5 });
    expect(map.hazards[0]).toBe('hazard');
    expect(map.images['av-sites-hazard']).toEqual({ warning: true });
    expect(map.images['av-sites-unknown']).toEqual({ warning: false });
    wind = { ...wind, overview: true }; channel.refit();
    expect(channel.marksFor().wind(site)).toEqual({ mps: null, fromDeg: null, gustMps: 5 });
    frame = 'f2'; channel.refit();
    expect(channel.marksFor().mark(site)).toBe(FIT_PLAIN);
    expect(channel.marksFor().hazard(site)).toBe('unknown');
    expect(channel.marksFor().wind(site)).toBeNull();
    expect(marks.wind(site)).toBeNull();
    expect(channel.marksFor().validMs).toBe(Date.parse(build.manifest.frames[1]!.validTime));
  } finally { channel.destroy(); vi.useRealTimers(); }
});

const starLayer = { 'star-rating': { methodId: nativeMethodId('star-rating') } };
const gustBuild = (layers = ['star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'cape-jkg'], descriptors = starLayer) =>
  ({ manifest: { buildId: 'b1', layers, descriptors: { maxSampleValues: 256, layers: descriptors }, frames: [{ id: 'f1', validTime: '2026-12-08T12:00:00Z' }] } }) as unknown as import('@av/client').PinnedBuild;

const clearLayers = Object.fromEntries(['star-rating', 'star-rating-reason', 'cape-jkg', 'precip-rate'].map(layer =>
  [layer, { status: 'valid', value: layer === 'star-rating' ? 5 : 0 }]));

async function gustFits(gustMps: number, build = gustBuild(), layers: Record<string, unknown> = clearLayers) {
  vi.useFakeTimers();
  const map = fakeMap(), site = { lat: 46, lon: 7 };
  const samples = vi.fn(async (_build, request) => ({ points: request.points.map((_point: unknown, index: number) => ({ index, sample: { frames: [{ id: 'f1', layers: { ...layers, 'wind-gust-10m': { status: 'valid', value: gustMps } } }] } })) }));
  const wind: LaunchWind = { key: {}, buildId: 'b1', frame: 'f1', validMs: 0, sample: () => ({ mps: 4, fromDeg: 180 }) };
  const channel = new SitesChannel(map as unknown as Map, view({ windVisible: true }), new SiteCatalog(async url => bodies[Number(/(\d+)\.json$/.exec(url)![1])]), 24, () => {}, () => wind,
    { api: { samples } as never, current: () => ({ build, frame: 'f1' }) });
  const seen: unknown[] = [];
  try {
    await vi.advanceTimersByTimeAsync(1);
    seen.push([channel.marksFor().mark(site), map.states[0]]);
    await vi.advanceTimersByTimeAsync(600);
    seen.push([channel.marksFor().mark(site), map.states[0]]);
    return { seen, hazards: [channel.marksFor().hazard(site), map.hazards[0]], layers: samples.mock.calls[0]?.[1].layers };
  } finally { channel.destroy(); vi.useRealTimers(); }
}

it.each([
  [STAR_CHECK_HAZARD_INPUT_MISSING, 0, 0, 'unknown', FIT_PLAIN],
  [STAR_CHECK_HAZARD_INPUT_MISSING, 0.5, 0, 'unknown', FIT_PLAIN],
  [STAR_CHECK_HAZARD_INPUT_MISSING, 1, 0, 'hazard', FIT_PLAIN],
  [STAR_CHECK_HAZARD_INPUT_MISSING, 0, 2, 'hazard', FIT_PLAIN],
  [0, 0, 0, 'clear', FIT_ON],
  [0, 0, 0, 'clear', FIT_ON, { 'star-rating': { methodId: 'native-star-rating-v14' } }]
] as const)('map and search #%# with checks %i, rain %f and storm %i', async (checks, rain, storm, hazard, fit, method?: typeof starLayer) => {
  const layers = ['star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'storm-level'];
  const build = gustBuild([...layers, 'cape-jkg'], method);
  const hour = starHour(0.5, 'height', 0, { 'precip-rate': rain, 'storm-level': storm }, checks);
  const marks = await gustFits(5, build, hour.layers);
  expect(marks.layers).toEqual(layers);
  expect(marks.hazards).toEqual([hazard, hazard]);
  expect(marks.seen[1]).toEqual([fit, fit]);
});

it('keeps a launch plain until all checks arrive, then re-fits it', async () => {
  // 9 m/s is 32 km/h: still cross once read.
  expect((await gustFits(9)).seen).toEqual([[FIT_PLAIN, FIT_PLAIN], [FIT_CROSS, FIT_CROSS]]);
  // 7 m/s is 25 km/h: the marker is promoted to a disc once read.
  expect((await gustFits(7)).seen).toEqual([[FIT_PLAIN, FIT_PLAIN], [FIT_ON, FIT_ON]]);
});

it('withholds green where the build has no launch gust to read', async () => {
  expect((await gustFits(9, gustBuild(['star-rating']))).seen).toEqual([[FIT_PLAIN, FIT_PLAIN], [FIT_PLAIN, FIT_PLAIN]]);
});

describe('the map gust', () => {
  /** Sixty launches 0.005° apart north from (45.85, 7), facing south: the first is past the nearest 51. */
  const many = { pge: { name: Array.from({ length: 60 }, (_, i) => `L${i}`), lat: [4_585_000, ...Array<number>(59).fill(500)], lon: [700_000, ...Array<number>(59).fill(0)], wind: Array<number>(60).fill(2 << 8) } };
  const far = { lat: 45.85, lon: 7 }, near = { lat: 46, lon: 7 };

  async function mapGust(
    load: GustLoad,
    check: (map: ReturnType<typeof fakeMap>, fits: () => number[], channel: SitesChannel, samples: ReturnType<typeof vi.fn>) => Promise<void>,
    options: {
      selected?: () => { lat: number; lon: number } | null;
      samples?: ReturnType<typeof vi.fn>;
    } = {}
  ) {
    vi.useFakeTimers();
    vi.mocked(traceMark).mockClear();
    const map = fakeMap(), build = gustBuild();
    const samples = options.samples ?? vi.fn(async (_build, request) => ({ points: request.points.map((_point: unknown, index: number) => ({ index, sample: { frames: [{ id: 'f1', layers: { ...clearLayers, 'wind-gust-10m': { status: 'valid', value: 5 } } }] } })) }));
    const wind: LaunchWind = { key: {}, buildId: 'b1', frame: 'f1', validMs: 0, sample: () => ({ mps: 4, fromDeg: 180 }) };
    const channel = new SitesChannel(map as unknown as Map, view({ windVisible: true }), new SiteCatalog(async () => many), 24, () => {}, () => wind,
      { api: { samples } as never, current: () => ({ build, frame: 'f1' }), gust: async () => gustReader(load), ...(options.selected ? { selected: options.selected } : {}) });
    try { await check(map, () => map.setFeatureState.mock.calls.flatMap(([, state]) => state.fit === undefined ? [] : [state.fit]), channel, samples); }
    finally { channel.destroy(); vi.useRealTimers(); }
    return channel;
  }

  it('shows no ring while pending, then reports final evaluated fit only after the weather batch resolves', async () => {
    // The read takes 250 ms; /samples resolves at 600 ms for the 51-point batch cap.
    await mapGust(async (_build, _frame, _view, sites) => { await new Promise(done => setTimeout(done, 250)); return new globalThis.Map(sites.map(site => [spotKey(site), 18])); }, async (map, fits) => {
      await vi.advanceTimersByTimeAsync(1);
      expect([map.states[0], fits()]).toEqual([undefined, []]);
      await vi.advanceTimersByTimeAsync(250);
      expect(map.states[0]).toBe(FIT_PLAIN);
      // Map gust landed, but /samples has not resolved yet: must not report launches as final.
      expect(vi.mocked(traceMark).mock.calls.filter(([name]) => name === 'av:launches')).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(350);
      expect(new Set(fits())).toEqual(new Set([FIT_PLAIN, FIT_ON]));
      expect(vi.mocked(traceMark).mock.calls.at(-1)).toEqual(['av:launches', {
        frame: 'f1', layer: null, buildId: 'b1',
        launches: { visible: 60, fitFinal: 51, pending: 9, unsupported: 0, msToFinal: 600, demotions: 0 }
      }]);
      expect(vi.mocked(traceMark).mock.calls.filter(([name]) => name === 'av:launches')).toHaveLength(1);
    });
  });

  it('distinguishes unsupported launches from evaluated and pending counts in av:launches', async () => {
    const samples = vi.fn(async (_build, request) => ({
      points: request.points.map((_point: unknown, index: number) => ({
        index,
        sample: {
          frames: [{
            id: 'f1',
            layers: index < 5
              ? { ...clearLayers, 'wind-gust-10m': { status: 'unavailable', value: null } }
              : { ...clearLayers, 'wind-gust-10m': { status: 'valid', value: 5 } }
          }]
        }
      }))
    }));
    await mapGust(async (_build, _frame, _view, sites) => new globalThis.Map(sites.map(site => [spotKey(site), 18])), async () => {
      await vi.advanceTimersByTimeAsync(601);
      expect(vi.mocked(traceMark).mock.calls.at(-1)).toEqual(['av:launches', {
        frame: 'f1', layer: null, buildId: 'b1',
        launches: { visible: 60, fitFinal: 46, pending: 9, unsupported: 5, msToFinal: 600, demotions: 0 }
      }]);
    }, { samples });
  });

  it('prioritizes selected and saved launches beyond the 51 nearest into the first /samples batch', async () => {
    const savedFar = { name: 'L1', lat: 45.855, lon: 7 };
    await mapGust(async (_build, _frame, _view, sites) => new globalThis.Map(sites.map(site => [spotKey(site), 18])), async (map, _fits, channel, samples) => {
      await vi.advanceTimersByTimeAsync(1);
      channel.setSaved([savedFar]);
      await vi.advanceTimersByTimeAsync(600);
      expect(samples).toHaveBeenCalledTimes(1);
      const requested = (samples.mock.calls[0]![1] as { points: { lat: number; lon: number }[] }).points;
      expect(requested).toHaveLength(51);
      expect(requested[0]).toMatchObject(far);
      expect(requested[1]).toMatchObject({ lat: savedFar.lat, lon: savedFar.lon });
      expect([map.states[0], map.states[1]]).toEqual([FIT_ON, FIT_ON]);
    }, { selected: () => far });
  });

  it('keeps a halo launch plain until /samples reads it', async () => {
    const halo = (site: { lat: number; lon: number }) => Math.abs(site.lat - near.lat) < 1e-9 || Math.abs(site.lat - far.lat) < 1e-9;
    await mapGust(async (_build, _frame, _view, sites) => new globalThis.Map(sites.filter(site => !halo(site)).map(site => [spotKey(site), 18])), async map => {
      await vi.advanceTimersByTimeAsync(251);
      const nearId = 30;
      expect([map.states[0], map.states[nearId], map.states[1]]).toEqual([FIT_PLAIN, FIT_PLAIN, FIT_PLAIN]);
      await vi.advanceTimersByTimeAsync(600);
      expect([map.states[0], map.states[nearId]]).toEqual([FIT_PLAIN, FIT_ON]);
    });
  });
});

describe('Option A launch-fit, map mark, and PointCard WindRose agreement (#465)', () => {
  const southSite = { name: 'South Launch', lat: 46, lon: 7, wind: 2 << 8, distanceM: 0, bearing: 0 };
  const validLayer = (value: number, interpolated = true) => ({ value, status: 'valid' as const, support: 0, interpolated, surfaceId: 'gfs-native' });
  const build = {
    manifest: {
      buildId: 'b1',
      layers: ['star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'cape-jkg'],
      descriptors: { maxSampleValues: 256, layers: { ...starLayer, 'wind-gust-10m': { timeSupport: 'valid-time' } } },
      frames: [
        { id: 'f1', validTime: '2026-12-08T12:00:00Z', intervalStart: '2026-12-08T12:00:00Z', intervalEnd: '2026-12-08T13:00:00Z' },
        { id: 'f2', validTime: '2026-12-08T13:00:00Z', intervalStart: '2026-12-08T13:00:00Z', intervalEnd: '2026-12-08T14:00:00Z' },
        { id: 'f3', validTime: '2026-12-08T14:00:00Z', intervalStart: '2026-12-08T14:00:00Z', intervalEnd: '2026-12-08T15:00:00Z' }
      ]
    }
  } as unknown as PinnedBuild;

  // The map's fit owns the search mark (site-search-box.test maps it); the card's dial reads the same verdict from its own values.
  const verdicts = (frame: PointFrame, aloft: { mps: number; fromDeg: number } | null) => {
    const card = pointCardValues(frame, build, { aloft });
    const { off, lee } = assessedHourPresentation({ values: card, units: 'metric', sectors: southSite.wind });
    return { card, rose: { off, lee } };
  };

  it('reconciles northerly donor vs southerly neighbors, 38 km/h donor gust vs 29.79 km/h blend, uniform southerly, tailwind, 750 m lee, absent aloft, and missing gust', async () => {
    vi.useFakeTimers();
    const map = fakeMap(), key = {};
    let frame = 'f1';
    let ground: { mps: number; fromDeg: number } = { mps: 8.5 / 3.6, fromDeg: 180 };
    let aloft: { mps: number; fromDeg: number } | null = { mps: 15 / 3.6, fromDeg: 180 };
    let gustMps: number | null = 29.79 / 3.6;
    const samples = vi.fn(async (_build, request) => ({
      points: request.points.map((_point: unknown, index: number) => ({
        index,
        sample: {
          frames: [{
            id: request.frames[0],
            intervalStart: '2026-12-08T12:00:00Z', intervalEnd: '2026-12-08T13:00:00Z',
            layers: gustMps === null ? {} : { ...clearLayers, 'wind-gust-10m': validLayer(gustMps) }
          }]
        }
      }))
    }));
    const wind = (): LaunchWind => ({
      key, buildId: 'b1', frame, validMs: Date.parse(build.manifest.frames[0]!.validTime),
      sample: (_lat, _lon, height) => height === 'surface' ? ground : height === ALOFT_M ? aloft : null
    });
    const channel = new SitesChannel(
      map as unknown as Map,
      view({ windVisible: true }),
      new SiteCatalog(async url => Number(/(\d+)\.json$/.exec(url)![1]) === tileKey(46, 7) ? tile([southSite.name], 46, 7, [southSite.wind]) : {}),
      24, () => {}, wind,
      { api: { samples } as never, current: () => ({ build, frame }) }
    );
    const makeFrame = (u: number, v: number, g: number | null, donorSpeed = 4, donorDir = 0, profileAloftV = -8): PointFrame => ({
      ...build.manifest.frames[0]!,
      layers: {
        'wind-10m-u': validLayer(u), 'wind-10m-v': validLayer(v),
        ...(g === null ? {} : { ...clearLayers, 'wind-gust-10m': validLayer(g) })
      },
      derived: { wind10mSpeedMps: donorSpeed, wind10mDirDeg: donorDir } as never,
      profile: {
        modelTerrainM: 1000, surfacePressureHpa: 900, status: 'valid',
        levels: [
          { pressureHpa: 850, heightM: 1500, temperatureC: 10, dewPointC: 2, uWindMps: 0, vWindMps: profileAloftV, omegaPaS: null },
          { pressureHpa: 800, heightM: 2000, temperatureC: 6, dewPointC: -2, uWindMps: 0, vWindMps: profileAloftV, omegaPaS: null }
        ]
      }
    });

    try {
      // 1. Northerly donor (N 14.4 km/h, G38, northerly lee aloft) vs 4-donor bilinear blend (S 8.5 km/h, G29.79, S 15 km/h aloft).
      await vi.advanceTimersByTimeAsync(601);
      expect([map.states[0], channel.marksFor().mark(southSite)]).toEqual([FIT_ON, FIT_ON]);
      let ui = verdicts(makeFrame(0, 8.5 / 3.6, 29.79 / 3.6), aloft);
      expect(ui.rose.off).toBe(false);
      expect(ui.rose.lee).toBe(false);
      expect(ui.card.windFromDeg).toBeCloseTo(180, 6);
      expect(channel.marksFor().gustWindowH).toBe(ui.card.gustWindowH);
      expect(channel.marksFor().wind(southSite)).toEqual({ ...ground, gustMps: ui.card.gustMps });

      // 2. Uniform southerly control (donor and bilinear both S 21.6 km/h, G20).
      ground = { mps: 6, fromDeg: 180 }; gustMps = 20 / 3.6; frame = 'f2';
      channel.refit();
      await vi.advanceTimersByTimeAsync(601);
      expect([map.states[0], channel.marksFor().mark(southSite)]).toEqual([FIT_ON, FIT_ON]);
      ui = verdicts(makeFrame(0, 6, 20 / 3.6, 6, 180, 4), aloft);
      expect(channel.marksFor().wind(southSite)).toEqual({ ...ground, gustMps: ui.card.gustMps });
      expect(ui.rose.off).toBe(false);

      // 3. Sourced-sector tailwind (>= 10 km/h: N 14 km/h on south launch) -> FIT_OFF on the map and the WindRose.
      ground = { mps: 14 / 3.6, fromDeg: 0 }; frame = 'f1';
      channel.refit();
      await vi.advanceTimersByTimeAsync(601);
      expect([map.states[0], channel.marksFor().mark(southSite)]).toEqual([FIT_OFF, FIT_OFF]);
      ui = verdicts(makeFrame(0, -14 / 3.6, 20 / 3.6), aloft);
      expect(ui.rose.off).toBe(true);

      // 4. 750 m lee disagreement: bilinear aloft turns northerly 28 km/h -> FIT_OFF + LEE everywhere.
      ground = { mps: 8.5 / 3.6, fromDeg: 180 }; aloft = { mps: 28 / 3.6, fromDeg: 0 }; frame = 'f2';
      channel.refit();
      await vi.advanceTimersByTimeAsync(601);
      expect([map.states[0], channel.marksFor().mark(southSite)]).toEqual([FIT_OFF, FIT_OFF]);
      ui = verdicts(makeFrame(0, 8.5 / 3.6, 20 / 3.6), aloft);
      expect(ui.rose.off).toBe(true);
      expect(ui.rose.lee).toBe(true);

      // 5. Absent aloft (#451): on-sector withholds green (FIT_PLAIN, no LEE), while tailwind still forces FIT_OFF.
      aloft = null; frame = 'f1';
      channel.refit();
      await vi.advanceTimersByTimeAsync(601);
      expect([map.states[0], channel.marksFor().mark(southSite)]).toEqual([FIT_PLAIN, FIT_PLAIN]);
      ui = verdicts(makeFrame(0, 8.5 / 3.6, 20 / 3.6), null);
      expect(ui.rose.lee).toBe(false);
      expect(ui.rose.off).toBe(false);

      ground = { mps: 14 / 3.6, fromDeg: 0 }; frame = 'f2';
      channel.refit();
      await vi.advanceTimersByTimeAsync(601);
      expect([map.states[0], channel.marksFor().mark(southSite)]).toEqual([FIT_OFF, FIT_OFF]);
      ui = verdicts(makeFrame(0, -14 / 3.6, 20 / 3.6), null);
      expect(ui.rose.off).toBe(true);

      // 6. A new hour without a gust stays plain even with valid aloft.
      ground = { mps: 15 / 3.6, fromDeg: 180 }; aloft = { mps: 15 / 3.6, fromDeg: 180 }; gustMps = null; frame = 'f3';
      channel.refit();
      await vi.advanceTimersByTimeAsync(601);
      expect([map.states[0], channel.marksFor().mark(southSite)]).toEqual([FIT_PLAIN, FIT_PLAIN]);
      ui = verdicts(makeFrame(0, 15 / 3.6, null), aloft);
      expect(ui.rose.off).toBe(false);
      expect(ui.card.gustMps).toBeNull();
      expect(channel.marksFor().wind(southSite)).toEqual({ ...ground, gustMps: null });
    } finally {
      channel.destroy();
      vi.useRealTimers();
    }
  });

  it('ignores a stale async /samples gust response arriving after advancing to a newer frame', async () => {
    vi.useFakeTimers();
    const map = fakeMap(), key = {};
    let frame = 'f1';
    let resolveF1!: (value: unknown) => void;
    const samples = vi.fn((_build, request) => {
      if (request.frames[0] === 'f1') {
        return new Promise(resolve => { resolveF1 = resolve; });
      }
      return Promise.resolve({
        points: request.points.map((_point: unknown, index: number) => ({
          index,
          sample: { frames: [{ id: 'f2', layers: { ...clearLayers, 'wind-gust-10m': validLayer(20 / 3.6) } }] }
        }))
      });
    });
    const wind = (): LaunchWind => ({
      key, buildId: 'b1', frame, validMs: Date.parse(build.manifest.frames[frame === 'f1' ? 0 : 1]!.validTime),
      sample: () => ({ mps: 15 / 3.6, fromDeg: 180 })
    });
    const channel = new SitesChannel(
      map as unknown as Map,
      view({ windVisible: true }),
      new SiteCatalog(async url => Number(/(\d+)\.json$/.exec(url)![1]) === tileKey(46, 7) ? tile([southSite.name], 46, 7, [southSite.wind]) : {}),
      24, () => {}, wind,
      { api: { samples } as never, current: () => ({ build, frame }) }
    );
    try {
      // Trigger f1 /samples request, keep it in flight.
      await vi.advanceTimersByTimeAsync(601);
      expect(samples).toHaveBeenCalledTimes(1);
      // Advance to f2 before f1 settles; f2 settles with calm 20 km/h gust -> FIT_ON.
      frame = 'f2';
      channel.refit();
      await vi.advanceTimersByTimeAsync(601);
      expect([map.states[0], channel.marksFor().mark(southSite)]).toEqual([FIT_ON, FIT_ON]);
      // Stale f1 response arrives with 45 km/h off-gust; must be ignored for f2.
      resolveF1({ points: [{ index: 0, sample: { frames: [{ id: 'f1', layers: { ...clearLayers, 'wind-gust-10m': validLayer(45 / 3.6) } }] } }] });
      await Promise.resolve();
      await Promise.resolve();
      expect([map.states[0], channel.marksFor().mark(southSite)]).toEqual([FIT_ON, FIT_ON]);
    } finally {
      channel.destroy();
      vi.useRealTimers();
    }
  });

  it('re-writes every stored fit and hazard on style.load even when layers are already present', async () => {
    vi.useFakeTimers();
    const map = fakeMap(), key = {};
    const samples = vi.fn((_build, request) => Promise.resolve({
      points: request.points.map((_point: unknown, index: number) => ({
        index,
        sample: {
          frames: [{
            id: 'f1',
            layers: index === 0
              ? { ...clearLayers, 'wind-gust-10m': validLayer(20 / 3.6) }
              : { ...clearLayers, 'precip-rate': validLayer(5), 'wind-gust-10m': validLayer(20 / 3.6) }
          }]
        }
      }))
    }));
    const wind = (): LaunchWind => ({
      key, buildId: 'b1', frame: 'f1', validMs: Date.parse(build.manifest.frames[0]!.validTime),
      sample: () => ({ mps: 15 / 3.6, fromDeg: 180 })
    });
    const channel = new SitesChannel(
      map as unknown as Map,
      view({ windVisible: true }),
      new SiteCatalog(async url => Number(/(\d+)\.json$/.exec(url)![1]) === tileKey(46, 7) ? tile(['Clear Launch', 'Rainy Launch'], 46, 7, [southSite.wind, southSite.wind]) : {}),
      24, () => {}, wind,
      { api: { samples } as never, current: () => ({ build, frame: 'f1' }) }
    );
    try {
      await vi.advanceTimersByTimeAsync(601);
      expect(map.layers['av-sites-dot']).toBeDefined();
      expect(map.states[0]).toBe(FIT_ON);
      expect(map.hazards[0]).toBe('clear');
      expect(map.hazards[1]).toBe('hazard');

      // Simulate MapLibre rebuilding style after WebGL context restore: layers remain, feature state is emptied.
      for (const id of Object.keys(map.states)) delete map.states[Number(id)];
      for (const id of Object.keys(map.hazards)) delete map.hazards[Number(id)];
      expect(map.states[0]).toBeUndefined();
      expect(map.hazards[1]).toBeUndefined();

      map.fire('style.load');
      expect(map.states[0]).toBe(FIT_ON);
      expect(map.hazards[0]).toBe('clear');
      expect(map.hazards[1]).toBe('hazard');
    } finally {
      channel.destroy();
      vi.useRealTimers();
    }
  });
});

it('restores the same map and search checks on a return, refits new wind and clears a withdrawn run', async () => {
  vi.useFakeTimers();
  const map = fakeMap(), site = { lat: 46, lon: 7 }, build = gustBuild();
  let frame = 'f1', direction = 180, withdrawn = false;
  let signal!: () => void;
  const stop = vi.fn();
  const samples = vi.fn(async (_build, request) => ({ points: request.points.map((_point: unknown, index: number) => ({
    index, sample: { frames: [{ id: request.frames[0], layers: { ...clearLayers,
      'wind-gust-10m': { status: 'valid', value: request.frames[0] === 'f1' ? 5 : 15 } } }] }
  })) }));
  const wind = () => ({ key: {}, frame, buildId: 'b1', validMs: 0, sample: () => ({ mps: 4, fromDeg: direction }) });
  const channel = new SitesChannel(map as unknown as Map, view({ windVisible: true }), new SiteCatalog(async url => bodies[Number(/(\d+)\.json$/.exec(url)![1])]), 24, () => {}, wind, {
    api: { samples, isWithdrawn: () => withdrawn, onWithdrawal: (listener: () => void) => { signal = listener; return stop; } } as never,
    current: () => ({ build, frame }),
    gust: async () => gustReader(async () => new globalThis.Map([[spotKey(site), 18]]))
  });
  const marks = () => {
    const search = channel.marksFor();
    return [map.states[0], search.mark(site), map.hazards[0], search.hazard(site), search.wind(site)?.gustMps];
  };
  try {
    await vi.advanceTimersByTimeAsync(601);
    const first = marks();
    expect(first).toEqual([FIT_ON, FIT_ON, 'clear', 'clear', 5]);
    frame = 'f2'; channel.refit(); await vi.advanceTimersByTimeAsync(601);
    expect(marks()).toEqual([FIT_PLAIN, FIT_PLAIN, 'hazard', 'hazard', 15]);
    frame = 'f1'; channel.refit();
    expect(marks()).toEqual(first);
    frame = 'f2'; channel.refit();
    direction = 0; frame = 'f1'; channel.refit();
    expect(marks()).toEqual([FIT_OFF, FIT_OFF, 'clear', 'clear', 5]);
    withdrawn = true; signal();
    expect(marks()).toEqual([FIT_PLAIN, FIT_PLAIN, 'unknown', 'unknown', null]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(samples).toHaveBeenCalledTimes(2);
  } finally { channel.destroy(); vi.useRealTimers(); }
  expect(stop).toHaveBeenCalledOnce();
});
