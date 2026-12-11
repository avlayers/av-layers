import type { Map } from 'maplibre-gl';
import { describe, expect, it, vi } from 'vitest';
import { metresPerPixel } from '../map/mercator';
import type { ChannelView } from '../../channels/channel';
import { SiteCatalog, tileKey } from './site-catalog';
import { SitesChannel, snapRadius } from './sites-layer';
import { FIT_CROSS, FIT_OFF, FIT_ON, FIT_PLAIN, FIT_SOAR, siteMarksVersion, type LaunchWind } from './launch-fit';
import { spotKey } from './saved-places';
import { traceMark } from '../../platform/trace';
import { gustReader, type GustLoad } from './launch-gust';

vi.mock('../../platform/trace', async original => ({ ...await original<typeof import('../../platform/trace')>(), traceMark: vi.fn() }));
vi.mock('./site-icon', () => ({ wingIcon: (ink: string, halo: string) => ({ ink, halo }), starIcon: (ink: string, halo: string) => ({ star: ink, halo }) }));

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
    getBounds: () => ({ getWest: () => map.lon - 0.5, getEast: () => map.lon + 0.5, getSouth: () => 45.8, getNorth: () => 46.2, contains: ([lon, lat]: [number, number]) => Math.abs(lon - map.lon) <= 0.5 && lat >= 45.8 && lat <= 46.2 }),
    getLayer: (id: string) => layers[id], getSource: (id: string) => sources[id],
    addSource: vi.fn((id: string, spec: Spec) => { if (!map.styled) throw new Error('Style is not done loading'); sources[id] = { ...spec, updateData: vi.fn() }; }),
    addLayer: vi.fn((spec: { id: string }, before?: string) => { layers[spec.id] = { ...spec, before }; }),
    removeLayer: vi.fn((id: string) => { delete layers[id]; }), removeSource: vi.fn((id: string) => { delete sources[id]; }),
    setPaintProperty: vi.fn(), setLayoutProperty: vi.fn(),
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

  it('draws the tiles around a rested view as dots and truncated names', async () => {
    const { map } = await rested();
    expect(map.layers['av-sites-dot']).toMatchObject({ minzoom: 6, maxzoom: 11 });
    expect(map.layers['av-sites-icon']).toMatchObject({ minzoom: 10 });
    expect(map.images['av-site-wing']).toEqual({ ink: '#c2410c', halo: 'rgba(250, 248, 244, 0.90)' });
    expect(map.layers['av-sites-label']).toMatchObject({ minzoom: 11 });
    expect(map.sources['av-sites']!.data.features.map(feature => feature.properties.n)).toEqual(['Launch', 'A very long launch name tha…']);
    expect(map.sources['av-sites']!.attribution).toMatch(/ParaglidingEarth.*OpenStreetMap/);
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

  it('snaps a nearby click at z8 and above to the launch', async () => {
    const { channel } = await rested();
    expect(channel.snap({ lat: 46.005, lon: 7.0 }, 10)).toEqual({ name: 'Launch', lat: 46, lon: 7, wind: 512 });
    expect(channel.snap({ lat: 46.005, lon: 7.0 }, 7)).toBeNull();
    expect(channel.snap({ lat: 46.005, lon: 7.0 }, 16)).toBeNull();
  });

  it('hides and stops snapping while peeking, and repaints on a theme change', async () => {
    const { map, channel } = await rested();
    channel.update(view({ peeking: true }));
    expect(map.setLayoutProperty).toHaveBeenCalledWith('av-sites-dot', 'visibility', 'none');
    expect(channel.snap({ lat: 46.0, lon: 7.0 }, 10)).toBeNull();
    channel.update(view({ peeking: true }));
    expect(map.setLayoutProperty).toHaveBeenCalledTimes(10);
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
    expect(map.states).toEqual({ 0: FIT_ON, 1: FIT_OFF });
    delete map.layers['av-sites-dot']; delete map.sources['av-sites']; map.states = {};
    map.fire('style.load');
    expect(map.states).toEqual({ 0: FIT_ON, 1: FIT_OFF });
    wind = { key, frame: 'f2', validMs: 2_000, sample: () => ({ mps: 4, fromDeg: 0 }) };
    channel.refit();
    expect(map.states).toEqual({ 0: FIT_OFF, 1: FIT_ON });
    // Zoomed out to z6 the dots still show the fit; below it every launch is plain.
    map.zoom = 6; map.fire('moveend');
    expect(map.states).toEqual({ 0: FIT_OFF, 1: FIT_ON });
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
    // Without the wind aloft a good launch is at best cross; the off one is off in search too.
    let marks = channel.marksFor();
    expect([marks.validMs, marks.mark(first), marks.mark(second), marks.mark({ lat: 1, lon: 1 })]).toEqual([1_000, FIT_CROSS, FIT_OFF, FIT_PLAIN]);
    expect(marks.mark(second)).toBe(map.states[1]);
    // The wind aloft arriving within the hour upgrades the mark and tells an open list.
    const version = siteMarksVersion.value;
    aloft = true; channel.refit();
    expect(siteMarksVersion.value).toBeGreaterThan(version);
    expect(channel.marksFor().mark(first)).toBe(FIT_ON);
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
    expect([marks.validMs, marks.mark(first), marks.mark(second)]).toEqual([3_000, FIT_OFF, FIT_ON]);
    channel.update(view({ windVisible: false }));
    marks = channel.marksFor();
    expect([marks.validMs, marks.mark(first)]).toEqual([NaN, FIT_PLAIN]);
    // Already plain: no change to announce.
    const quiet = siteMarksVersion.value;
    channel.refit();
    expect(siteMarksVersion.value).toBe(quiet);
  });

  it('moves marks between loaded hours without a plain step', async () => {
    const map = fakeMap(), key = {};
    const hour = (frame: string, fromDeg: number): LaunchWind => ({ key, frame, validMs: 0, sample: () => ({ mps: 4, fromDeg }) });
    let wind = hour('f1', 180);
    const channel = new SitesChannel(map as unknown as Map, view({ windVisible: true }), new SiteCatalog(url => Promise.resolve(bodies[Number(/(\d+)\.json$/.exec(url)![1])] ?? {})), 24, () => {}, () => wind);
    await settle();
    expect(map.states[0]).toBe(FIT_ON);
    for (const [frame, fromDeg] of [['f2', 190], ['f3', 0], ['f4', 180]] as const) {
      map.setFeatureState.mockClear();
      wind = hour(frame, fromDeg);
      channel.refit();
      const written = map.setFeatureState.mock.calls.filter(([{ id }]) => id === 0).map(([, state]) => state.fit);
      expect(written).not.toContain(FIT_PLAIN);
    }
    expect(map.states).toEqual({ 0: FIT_ON, 1: FIT_OFF });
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
    expect(map.layers['av-sites-badge']).toMatchObject({ minzoom: 10.3 });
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
    expect(map.states[0]).toBe(FIT_CROSS);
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
});


it('keeps a wind-sector mark under the same-hour hazard and drops a lagging wind mark', async () => {
  vi.useFakeTimers();
  const map = fakeMap(), site = { lat: 46, lon: 7 };
  const build = { manifest: { buildId: 'b1', layers: ['star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'cape-jkg'], descriptors: { maxSampleValues: 256, layers: {} }, frames: [{ id: 'f1', validTime: '2026-12-08T12:00:00Z' }, { id: 'f2', validTime: '2026-12-08T13:00:00Z' }] } } as unknown as import('@av/client').PinnedBuild;
  let frame = 'f1';
  const samples = vi.fn(async (_build, request) => ({ points: request.points.map((_point: unknown, index: number) => ({ index, sample: { frames: [{ id: request.frames[0], layers: { 'star-rating': { status: 'hazard', value: null }, 'wind-gust-10m': { status: 'valid', value: 5 } } }] } })) }));
  const wind: LaunchWind = { key: {}, buildId: 'b1', frame: 'f1', validMs: Date.parse(build.manifest.frames[0]!.validTime), sample: () => ({ mps: 4, fromDeg: 180 }) };
  const channel = new SitesChannel(map as unknown as Map, view({ windVisible: true }), new SiteCatalog(async url => bodies[Number(/(\d+)\.json$/.exec(url)![1])]), 24, () => {}, () => wind,
    { api: { samples } as never, current: () => ({ build, frame }) });
  try {
    await vi.advanceTimersByTimeAsync(601);
    expect(channel.marksFor().mark(site)).toBe(FIT_ON);
    expect(channel.marksFor().hazard(site)).toBe('hazard');
    expect(map.hazards[0]).toBe('hazard');
    frame = 'f2'; channel.refit();
    expect(channel.marksFor().mark(site)).toBe(FIT_PLAIN);
    expect(channel.marksFor().hazard(site)).toBe('unknown');
    expect(channel.marksFor().validMs).toBe(Date.parse(build.manifest.frames[1]!.validTime));
  } finally { channel.destroy(); vi.useRealTimers(); }
});

const gustBuild = (layers = ['star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'cape-jkg']) =>
  ({ manifest: { buildId: 'b1', layers, descriptors: { maxSampleValues: 256, layers: {} }, frames: [{ id: 'f1', validTime: '2026-12-08T12:00:00Z' }] } }) as unknown as import('@av/client').PinnedBuild;

async function gustFits(gustMps: number, build = gustBuild()) {
  vi.useFakeTimers();
  const map = fakeMap(), site = { lat: 46, lon: 7 };
  const samples = vi.fn(async (_build, request) => ({ points: request.points.map((_point: unknown, index: number) => ({ index, sample: { frames: [{ id: 'f1', layers: { 'wind-gust-10m': { status: 'valid', value: gustMps } } }] } })) }));
  const wind: LaunchWind = { key: {}, buildId: 'b1', frame: 'f1', validMs: 0, sample: () => ({ mps: 4, fromDeg: 180 }) };
  const channel = new SitesChannel(map as unknown as Map, view({ windVisible: true }), new SiteCatalog(async url => bodies[Number(/(\d+)\.json$/.exec(url)![1])]), 24, () => {}, () => wind,
    { api: { samples } as never, current: () => ({ build, frame: 'f1' }) });
  const seen: unknown[] = [];
  try {
    await vi.advanceTimersByTimeAsync(1);
    seen.push([channel.marksFor().mark(site), map.states[0]]);
    await vi.advanceTimersByTimeAsync(600);
    seen.push([channel.marksFor().mark(site), map.states[0]]);
  } finally { channel.destroy(); vi.useRealTimers(); }
  return seen;
}

it('keeps a launch at best cross until its gust is read, then re-fits it', async () => {
  // 9 m/s is 32 km/h: still cross once read.
  expect(await gustFits(9)).toEqual([[FIT_CROSS, FIT_CROSS], [FIT_CROSS, FIT_CROSS]]);
  // 7 m/s is 25 km/h: the ring is promoted to a disc once read.
  expect(await gustFits(7)).toEqual([[FIT_CROSS, FIT_CROSS], [FIT_ON, FIT_ON]]);
});

it('keeps the mean-wind fit where the build has no launch gust to read', async () => {
  expect(await gustFits(9, gustBuild(['star-rating']))).toEqual([[FIT_ON, FIT_ON], [FIT_ON, FIT_ON]]);
});

describe('the map gust', () => {
  /** Sixty launches 0.005° apart north from (45.85, 7), facing south: the first is past the nearest 51. */
  const many = { pge: { name: Array.from({ length: 60 }, (_, i) => `L${i}`), lat: [4_585_000, ...Array<number>(59).fill(500)], lon: [700_000, ...Array<number>(59).fill(0)], wind: Array<number>(60).fill(2 << 8) } };
  const far = { lat: 45.85, lon: 7 }, near = { lat: 46, lon: 7 };

  async function mapGust(load: GustLoad, check: (map: ReturnType<typeof fakeMap>, fits: () => number[]) => Promise<void>) {
    vi.useFakeTimers();
    const map = fakeMap(), build = gustBuild();
    const samples = vi.fn(async (_build, request) => ({ points: request.points.map((_point: unknown, index: number) => ({ index, sample: { frames: [{ id: 'f1', layers: { 'wind-gust-10m': { status: 'valid', value: 5 } } }] } })) }));
    const wind: LaunchWind = { key: {}, buildId: 'b1', frame: 'f1', validMs: 0, sample: () => ({ mps: 4, fromDeg: 180 }) };
    const channel = new SitesChannel(map as unknown as Map, view({ windVisible: true }), new SiteCatalog(async () => many), 24, () => {}, () => wind,
      { api: { samples } as never, current: () => ({ build, frame: 'f1' }), gust: async () => gustReader(load) });
    try { await check(map, () => map.setFeatureState.mock.calls.flatMap(([, state]) => state.fit === undefined ? [] : [state.fit])); }
    finally { channel.destroy(); vi.useRealTimers(); }
    return channel;
  }

  it('shows no ring while pending, then marks launches past the batch final at once', async () => {
    // The read takes 250 ms.
    await mapGust(async (_build, _frame, _view, sites) => { await new Promise(done => setTimeout(done, 250)); return new globalThis.Map(sites.map(site => [spotKey(site), 18])); }, async (map, fits) => {
      await vi.advanceTimersByTimeAsync(1);
      expect([map.states[0], fits()]).toEqual([undefined, []]);
      await vi.advanceTimersByTimeAsync(250);
      expect(map.states[0]).toBe(FIT_ON);
      expect(vi.mocked(traceMark).mock.calls.at(-1)).toEqual(['av:launches', { frame: 'f1', layer: null, buildId: 'b1', launches: { visible: 60, fitFinal: 60, msToFinal: 250, demotions: 0 } }]);
      await vi.advanceTimersByTimeAsync(600);
      expect(new Set(fits())).toEqual(new Set([FIT_ON]));
      expect(vi.mocked(traceMark).mock.calls.filter(([name]) => name === 'av:launches')).toHaveLength(1);
    });
  });

  it('keeps a halo launch a ring until /samples reads it', async () => {
    const halo = (site: { lat: number; lon: number }) => Math.abs(site.lat - near.lat) < 1e-9 || Math.abs(site.lat - far.lat) < 1e-9;
    await mapGust(async (_build, _frame, _view, sites) => new globalThis.Map(sites.filter(site => !halo(site)).map(site => [spotKey(site), 18])), async map => {
      await vi.advanceTimersByTimeAsync(251);
      const nearId = 30;
      expect([map.states[0], map.states[nearId], map.states[1]]).toEqual([FIT_CROSS, FIT_CROSS, FIT_ON]);
      await vi.advanceTimersByTimeAsync(600);
      expect([map.states[0], map.states[nearId]]).toEqual([FIT_CROSS, FIT_ON]);
    });
  });
});

describe('the soarable tier', () => {
  /** A south-facing coastal cliff (rf 181: one face, 180°), S good and SE, SW possible. */
  const cliff = { pge: { name: ['Cliff'], lat: [4_600_000], lon: [700_000], wind: [1 << 6 | 2 << 8 | 1 << 10], rf: [181] } };

  async function soarFit(model: string, leadH: number, fromDeg = 180) {
    vi.useFakeTimers();
    const map = fakeMap(), cycle = '2026-12-08T00:00:00Z', validTime = new Date(Date.parse(cycle) + leadH * 3_600_000).toISOString();
    const build = { manifest: { buildId: 'b1', model, cycle, layers: ['star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'cape-jkg'], descriptors: { maxSampleValues: 256, layers: {} }, frames: [{ id: 'f1', validTime }] } } as unknown as import('@av/client').PinnedBuild;
    const samples = vi.fn(async (_build, request) => ({ points: request.points.map((_point: unknown, index: number) => ({ index, sample: { frames: [{ id: 'f1', layers: { 'wind-gust-10m': { status: 'valid', value: 5 } } }] } })) }));
    const wind: LaunchWind = { key: {}, buildId: 'b1', frame: 'f1', validMs: Date.parse(validTime), sample: () => ({ mps: 4, fromDeg }) };
    const channel = new SitesChannel(map as unknown as Map, view({ windVisible: true }), new SiteCatalog(async () => cliff), 24, () => {}, () => wind,
      { api: { samples } as never, current: () => ({ build, frame: 'f1' }) });
    try { await vi.advanceTimersByTimeAsync(601); return [channel.marksFor().mark({ lat: 46, lon: 7 }), map.states[0]]; }
    finally { channel.destroy(); vi.useRealTimers(); }
  }

  it('marks a coastal ridge soarable on ICON-EU for the first 12 h only', async () => {
    expect(await soarFit('icon-eu', 12)).toEqual([FIT_SOAR, FIT_SOAR]);
    expect(await soarFit('icon-eu', 13)).toEqual([FIT_ON, FIT_ON]);
    expect(await soarFit('gfs', 3)).toEqual([FIT_ON, FIT_ON]);
    expect(await soarFit('icon-eu', 3, 120)).toEqual([FIT_CROSS, FIT_CROSS]);
  });
});
