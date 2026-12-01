import type { Map } from 'maplibre-gl';
import { describe, expect, it, vi } from 'vitest';
import type { ChannelView } from '../../channels/channel';
import { catalogFrom } from './site-catalog';
import { SitesChannel, snapRadius } from './sites-layer';

const catalog = catalogFrom([{ v: 1, source: 'test', name: ['Launch', 'A very long launch name that keeps going'], lat: [4_600_000, 5_000], lon: [700_000, 0] }]);

function fakeMap() {
  type Spec = Record<string, unknown> & { data: { features: { properties: { n?: string } }[] } };
  const layers: Record<string, Partial<Spec>> = {}, sources: Record<string, Spec> = {}, handlers: Record<string, (() => void)[]> = {};
  const map = {
    layers, sources, canvas: { style: { cursor: '' } }, zoom: 9,
    on: vi.fn((event: string, ...rest: unknown[]) => { (handlers[event] ??= []).push(rest.at(-1) as () => void); }),
    off: vi.fn((event: string, ...rest: unknown[]) => { handlers[event] = (handlers[event] ?? []).filter(handler => handler !== rest.at(-1)); }),
    fire: (event: string) => [...handlers[event] ?? []].forEach(handler => handler()),
    getZoom: () => map.zoom,
    getLayer: (id: string) => layers[id], getSource: (id: string) => sources[id],
    addSource: vi.fn((id: string, spec: Spec) => { sources[id] = spec; }),
    addLayer: vi.fn((spec: { id: string }, before?: string) => { layers[spec.id] = { ...spec, before }; }),
    removeLayer: vi.fn((id: string) => { delete layers[id]; }), removeSource: vi.fn((id: string) => { delete sources[id]; }),
    setPaintProperty: vi.fn(), setLayoutProperty: vi.fn(),
    getCanvas: () => map.canvas
  };
  return map;
}

const view = (overrides: Partial<ChannelView> = {}) => ({ theme: 'stone', peeking: false, ...overrides }) as ChannelView;

async function loaded() {
  const map = fakeMap();
  const channel = new SitesChannel(map as unknown as Map, view(), () => Promise.resolve(catalog));
  map.fire('idle');
  await Promise.resolve(); await Promise.resolve();
  return { map, channel };
}

describe('snapRadius', () => {
  it('caps the pixel radius at 2 km and turns off below z8', () => {
    expect(snapRadius(46, 7.9, 24)).toBe(0);
    expect(snapRadius(46, 8, 24)).toBe(2_000);
    expect(snapRadius(46, 13, 24)).toBeCloseTo(24 * 40_075_016.686 * Math.cos(46 * Math.PI / 180) / (512 * 2 ** 13), 6);
    expect(snapRadius(46, 13, 36)).toBeCloseTo(snapRadius(46, 13, 24) * 1.5, 6);
  });
});

describe('SitesChannel', () => {
  it('loads once the map rests at z7 or closer, then draws dots and truncated names below peak labels', async () => {
    const map = fakeMap();
    map.layers['peak-minor'] = {};
    map.zoom = 5;
    const load = vi.fn(() => Promise.resolve(catalog));
    new SitesChannel(map as unknown as Map, view(), load);
    map.fire('idle');
    expect(load).not.toHaveBeenCalled();
    map.zoom = 7;
    map.fire('idle'); map.fire('idle');
    expect(load).toHaveBeenCalledTimes(1);
    await Promise.resolve(); await Promise.resolve();
    expect(map.layers['av-sites-dot']).toMatchObject({ minzoom: 8, before: 'peak-minor' });
    expect(map.layers['av-sites-label']).toMatchObject({ minzoom: 11, before: 'peak-minor' });
    const names = map.sources['av-sites']!.data.features.map(feature => feature.properties.n);
    expect(names).toEqual(['Launch', 'A very long launch name tha…']);
    expect(map.sources['av-sites']!.attribution).toMatch(/ParaglidingEarth.*OpenStreetMap/);
  });

  it('snaps a nearby click at z8 and above to the launch, and names it', async () => {
    const { channel } = await loaded();
    expect(channel.snap({ lat: 46.005, lon: 7.0 }, 10)).toEqual({ lat: 46, lon: 7 });
    expect(channel.snap({ lat: 46.005, lon: 7.0 }, 7)).toBeNull();
    expect(channel.snap({ lat: 46.005, lon: 7.0 }, 16)).toBeNull();
    expect(channel.nameAt({ lat: 46, lon: 7 })).toBe('Launch');
    expect(channel.nameAt({ lat: 46.005, lon: 7 })).toBeNull();
  });

  it('hides and stops snapping while peeking, and repaints on a theme change', async () => {
    const { map, channel } = await loaded();
    channel.update(view({ peeking: true }));
    expect(map.setLayoutProperty).toHaveBeenCalledWith('av-sites-dot', 'visibility', 'none');
    expect(channel.snap({ lat: 46.0, lon: 7.0 }, 10)).toBeNull();
    channel.update(view({ peeking: true }));
    expect(map.setLayoutProperty).toHaveBeenCalledTimes(2);
    channel.update(view({ theme: 'slate', peeking: false }));
    expect(map.setPaintProperty).toHaveBeenCalledWith('av-sites-dot', 'circle-color', '#94a3b8');
  });

  it('stays through clear and leaves the map on destroy', async () => {
    const { map, channel } = await loaded();
    channel.clear();
    expect(map.layers['av-sites-dot']).toBeDefined();
    channel.destroy();
    expect(map.layers).toEqual({});
    expect(map.sources).toEqual({});
  });
});
