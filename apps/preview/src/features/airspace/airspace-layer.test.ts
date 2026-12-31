import { waitFor } from '~tests/wait-for.js';
import type { Map } from 'maplibre-gl';
import { describe, expect, it, vi } from 'vitest';
import { weatherContourBeforeId } from '../sky/sky-layer-order';
import { AirspaceChannel } from './airspace-channel';
import { airspaceFailedIn, strongFloorM } from './airspace-layer';
import { TERRAIN_TILE_SIZE as DEM_TILE_SIZE } from '@av/client/terrain';
import * as terrain from '@av/client/terrain';
import * as connection from '../../platform/connection';
import type { ChannelView } from '../../channels/channel';

const protocol = vi.hoisted(() => ({ handler: null as null | ((params: { url: string }, controller: AbortController) => Promise<{ data: ArrayBuffer }>) }));
vi.mock('maplibre-gl', async original => ({
  LngLat: (await original<typeof import('maplibre-gl')>()).LngLat,
  addProtocol: (_scheme: string, handler: typeof protocol.handler) => { protocol.handler = handler; }
}));
vi.mock('./airspace-release', () => ({ AIRSPACE_TAG: 'airspace-2026-12-14-7', AIRSPACE_MIN_ZOOM: 7 }));

/** A style as an ordered list of layer ids, with MapLibre's insert-before semantics. */
function fakeMap(ids: string[]) {
  const order = [...ids], sources: Record<string, Record<string, unknown>> = {}, specs: Record<string, Record<string, unknown>> = {};
  const handlers: Record<string, Set<() => void>> = {};
  const map = {
    order, sources, specs, styled: true,
    on: vi.fn((event: string, handler: () => void) => { (handlers[event] ??= new Set()).add(handler); }),
    off: vi.fn((event: string, handler: () => void) => { handlers[event]?.delete(handler); }),
    emit: (event: string) => { for (const handler of [...(handlers[event] ?? [])]) handler(); },
    reload: (next: string[]) => { order.splice(0, order.length, ...next); for (const id in sources) delete sources[id]; map.emit('style.load'); },
    getLayer: (id: string) => order.includes(id) ? { id } : undefined, getLayersOrder: () => [...order],
    getSource: (id: string) => sources[id],
    addSource: (id: string, spec: Record<string, unknown>) => { if (!map.styled) throw new Error('Style is not done loading.'); sources[id] = spec; },
    addLayer: (spec: Record<string, unknown> & { id: string }, before?: string) => {
      specs[spec.id] = spec;
      order.splice(before ? order.indexOf(before) : order.length, 0, spec.id);
    },
    removeLayer: (id: string) => { order.splice(order.indexOf(id), 1); }, removeSource: (id: string) => { delete sources[id]; },
    getLayoutProperty: vi.fn((id: string, prop: string) => (specs[id]?.layout as Record<string, unknown> | undefined)?.[prop]),
    setLayoutProperty: vi.fn((id: string, prop: string, value: unknown) => {
      if (specs[id]) ((specs[id]!.layout ??= {}) as Record<string, unknown>)[prop] = value;
    }),
    setFilter: vi.fn((id: string, filter: unknown) => { if (specs[id]) specs[id]!.filter = filter; }),
    setPaintProperty: vi.fn((id: string, prop: string, value: unknown) => {
      const paint = specs[id]?.paint as Record<string, unknown> | undefined;
      if (paint) paint[prop] = value;
    })
  };
  return map;
}

const view = (overrides: Partial<ChannelView> = {}) => ({ theme: 'stone', peeking: false, airspaceVisible: true, ...overrides }) as ChannelView;
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const BASEMAP = ['background', 'roads', 'aero-strip', 'peak-minor', 'place-city'];
const AIRSPACE = ['av-airspace-band', 'av-airspace-band-quiet', 'av-airspace-halo', 'av-airspace-edge', 'av-airspace-dash', 'av-airspace-line-label'];

async function shown(ids = BASEMAP) {
  const map = fakeMap(ids), channel = new AirspaceChannel(map as unknown as Map);
  channel.update(view());
  await waitFor(() => expect(map.order).toContain('av-airspace-point-label'));
  return { map, channel };
}


/** Evaluates the subset of MapLibre expressions used by `airspace-layer.ts`. */
function evalExpr(expr: unknown, zoom: number, props: Record<string, unknown>): unknown {
  if (!Array.isArray(expr)) return expr;
  const [op, ...rest] = expr;
  const ev = (e: unknown) => evalExpr(e, zoom, props);
  switch (op) {
    case 'zoom': return zoom;
    case 'geometry-type': return 'Polygon';
    case 'get': return props[rest[0] as string];
    case 'literal': return rest[0];
    case 'to-string': return String(ev(rest[0]) ?? '');
    case 'upcase': return String(ev(rest[0])).toUpperCase();
    case 'slice': return String(ev(rest[0])).slice(ev(rest[1]) as number, rest[2] === undefined ? undefined : ev(rest[2]) as number);
    case 'in': {
      const needle = ev(rest[0]), haystack = ev(rest[1]);
      return Array.isArray(haystack) ? haystack.includes(needle) : String(haystack).includes(String(needle));
    }
    case '==': return ev(rest[0]) === ev(rest[1]);
    case '<=': return (ev(rest[0]) as number) <= (ev(rest[1]) as number);
    case '!=': return ev(rest[0]) !== ev(rest[1]);
    case '!': return !ev(rest[0]);
    case 'all': return rest.every(e => Boolean(ev(e)));
    case 'any': return rest.some(e => Boolean(ev(e)));
    case '*': return (ev(rest[0]) as number) * (ev(rest[1]) as number);
    case 'min': return Math.min(...rest.map(e => ev(e) as number));
    case 'case': {
      for (let i = 0; i < rest.length - 1; i += 2) if (ev(rest[i])) return ev(rest[i + 1]);
      return ev(rest[rest.length - 1]);
    }
    case 'match': {
      const value = ev(rest[0]);
      for (let i = 1; i < rest.length - 1; i += 2) {
        const label = rest[i];
        if (Array.isArray(label) ? label.includes(value) : label === value) return ev(rest[i + 1]);
      }
      return ev(rest[rest.length - 1]);
    }
    case 'step': {
      const input = ev(rest[0]) as number;
      let out = rest[1];
      for (let i = 2; i < rest.length; i += 2) {
        if (input >= (rest[i] as number)) out = rest[i + 1];
        else break;
      }
      return ev(out);
    }
    case 'interpolate': {
      const [curve, inputExpr, ...stops] = rest;
      const input = ev(inputExpr) as number;
      const base = Array.isArray(curve) && curve[0] === 'exponential' ? (curve[1] as number) : 1;
      if (input <= (stops[0] as number)) return ev(stops[1]);
      for (let i = 0; i < stops.length - 2; i += 2) {
        const x0 = stops[i] as number, x1 = stops[i + 2] as number;
        if (input <= x1) {
          const y0 = ev(stops[i + 1]) as number, y1 = ev(stops[i + 3]) as number;
          const t = base === 1 ? (input - x0) / (x1 - x0) : (base ** (input - x0) - 1) / (base ** (x1 - x0) - 1);
          return y0 + t * (y1 - y0);
        }
      }
      return ev(stops[stops.length - 1]);
    }
    default: throw new Error(`Unsupported expression op: ${String(op)}`);
  }
}

describe('AirspaceChannel', () => {
  it('loads nothing until the switch is on', async () => {
    const map = fakeMap(BASEMAP), channel = new AirspaceChannel(map as unknown as Map);
    channel.update(view({ airspaceVisible: false }));
    channel.update(view({ peeking: true }));
    await settle();
    expect(map.order).toEqual(BASEMAP);
  });

  it('installs once the style loads when the module arrives first', async () => {
    const map = fakeMap([]), channel = new AirspaceChannel(map as unknown as Map);
    map.styled = false;
    channel.update(view());
    await waitFor(() => expect(map.on).toHaveBeenCalledWith('style.load', expect.any(Function)));
    expect(map.order).toEqual([]);
    map.styled = true;
    map.reload(BASEMAP);
    expect(map.order).toContain('av-airspace-point-label');
    channel.update(view({ airspaceVisible: false }));
    expect(map.setLayoutProperty).toHaveBeenCalledWith('av-airspace-edge', 'visibility', 'none');
  });

  it('draws under airfield names and over weather lines, with point labels over basemap labels', async () => {
    const { map } = await shown();
    expect(map.order).toEqual(['background', 'roads', ...AIRSPACE, 'aero-strip', 'peak-minor', 'place-city', 'av-airspace-point-label']);
    // Weather contours installed later still go under airspace.
    expect(weatherContourBeforeId(map as unknown as Map)).toBe('av-airspace-band');
    expect(map.sources['av-airspace']).toMatchObject({ minzoom: 7, maxzoom: 7, attribution: expect.stringContaining('(CC BY-NC 4.0), 2026-12-14') });
  });

  it('tints no MATZ, and gates overview layers to z7 and quiet bands / labels to z10', async () => {
    const { map } = await shown(), notice = JSON.stringify(['!=', ['get', 'k'], 'notice']);
    for (const id of ['av-airspace-band', 'av-airspace-band-quiet']) expect(JSON.stringify(map.specs[id]!.filter)).toContain(notice);
    expect([
      map.specs['av-airspace-band']!.minzoom,
      map.specs['av-airspace-edge']!.minzoom,
      map.specs['av-airspace-dash']!.minzoom,
      map.specs['av-airspace-band-quiet']!.minzoom,
      map.specs['av-airspace-line-label']!.minzoom,
      map.specs['av-airspace-point-label']!.minzoom
    ]).toEqual([7, 7, 7, 10, 10, 10]);
  });

  it('excludes legacy NZ CFZ polygons and routes legacy NZ MBZ polygons to dash', async () => {
    const { map } = await shown();
    const matches = (id: string, props: Record<string, unknown>) => Boolean(evalExpr(map.specs[id]!.filter, 10, props));
    const cfz = { k: 'ctl', c: 'B', n: 'NZC776 QUEENSTOWN CFZ', f: '0 ft GND', lo: 0 };
    const cfzLower = { k: 'ctl', c: 'B', n: 'nzc776 queenstown cfz', f: '0 ft GND', lo: 0 };
    const mbz = { k: 'ctl', c: 'A', n: 'NZB978 WANAKA MBZ', f: '0 ft GND', lo: 0 };
    const mbzLower = { k: 'ctl', c: 'A', n: 'nzb978 wanaka mbz', f: '0 ft GND', lo: 0 };
    const missingName = { k: 'ctl', c: 'B', f: '0 ft GND', lo: 0 };
    const nonStringName = { k: 'ctl', c: 'A', n: null, f: '0 ft GND', lo: 0 };
    const cta = { k: 'ctl', c: 'C', n: 'NZA742 QUEENSTOWN CTA', f: '6500 ft MSL', lo: 1981 };
    for (const id of ['av-airspace-band', 'av-airspace-band-quiet', 'av-airspace-edge', 'av-airspace-dash']) {
      expect(matches(id, cfz)).toBe(false);
      expect(matches(id, cfzLower)).toBe(false);
    }
    expect(matches('av-airspace-edge', mbz)).toBe(false);
    expect(matches('av-airspace-dash', mbz)).toBe(true);
    expect(matches('av-airspace-band', mbz)).toBe(true);
    expect(matches('av-airspace-edge', mbzLower)).toBe(false);
    expect(matches('av-airspace-dash', mbzLower)).toBe(true);
    expect(matches('av-airspace-edge', missingName)).toBe(true);
    expect(matches('av-airspace-dash', missingName)).toBe(false);
    expect(matches('av-airspace-edge', nonStringName)).toBe(true);
    expect(matches('av-airspace-dash', nonStringName)).toBe(false);
    expect(matches('av-airspace-edge', cta)).toBe(true);
    expect(matches('av-airspace-dash', cta)).toBe(false);
  });

  it('uses overview styling at z7 while preserving exact z8+ band widths, edge widths and opacities', async () => {
    const { map } = await shown();
    const bandPaint = map.specs['av-airspace-band']!.paint as Record<string, unknown>;
    const edgePaint = map.specs['av-airspace-edge']!.paint as Record<string, unknown>;
    const dashPaint = map.specs['av-airspace-dash']!.paint as Record<string, unknown>;
    expect(dashPaint['line-width']).toEqual(edgePaint['line-width']);
    expect(dashPaint['line-opacity']).toEqual(edgePaint['line-opacity']);

    const large = { r: 100_000 }, tiny = { r: 500 };
    // Band width: z7 = 2 px, z8+ anchored at 8 (3, 4.5, 6, 7.5, 9), half offset, and capped by inscribed radius.
    expect(evalExpr(bandPaint['line-width'], 7, large)).toBeCloseTo(2, 6);
    expect(evalExpr(bandPaint['line-offset'], 7, large)).toBeCloseTo(1, 6);
    expect(evalExpr(bandPaint['line-width'], 8, large)).toBeCloseTo(3, 6);
    expect(evalExpr(bandPaint['line-width'], 9, large)).toBeCloseTo(4.5, 6);
    expect(evalExpr(bandPaint['line-width'], 10, large)).toBeCloseTo(6, 6);
    expect(evalExpr(bandPaint['line-width'], 12, large)).toBeCloseTo(9, 6);
    expect(evalExpr(bandPaint['line-width'], 7, tiny) as number).toBeLessThan(2);

    const strongCtl = { k: 'ctl', lo: 1500 };
    const strongRadio = { k: 'radio', lo: 0 };
    const strongNogo = { k: 'nogo', lo: 0 };
    const strongDanger = { k: 'danger', lo: 1000 };
    const strongNotice = { k: 'notice', lo: 0 };
    const highCtl = { k: 'ctl', lo: 4000 };

    // Edge width: lighter at z7 (0.75 / 1.0 loud), unchanged at z8 (0.9 / 1.2 loud / 0.8 subdued) and z12 (1.6 / 0.8).
    expect(evalExpr(edgePaint['line-width'], 7, strongCtl)).toBeCloseTo(0.75, 6);
    expect(evalExpr(edgePaint['line-width'], 7, strongRadio)).toBeCloseTo(0.75, 6);
    expect(evalExpr(edgePaint['line-width'], 7, strongNogo)).toBeCloseTo(1.0, 6);
    expect(evalExpr(edgePaint['line-width'], 7, strongDanger)).toBeCloseTo(1.0, 6);
    expect(evalExpr(edgePaint['line-width'], 8, strongCtl)).toBeCloseTo(0.9, 6);
    expect(evalExpr(edgePaint['line-width'], 8, strongDanger)).toBeCloseTo(1.1, 6);
    expect(evalExpr(edgePaint['line-width'], 8, strongNogo)).toBeCloseTo(1.2, 6);
    expect(evalExpr(bandPaint['line-opacity'], 8, strongDanger)).toBeCloseTo(0.11, 6);
    expect(evalExpr(bandPaint['line-opacity'], 8, strongNogo)).toBeCloseTo(0.22, 6);
    expect(evalExpr(dashPaint['line-dasharray'], 8, strongDanger)).toEqual([5, 3]);
    expect(evalExpr(dashPaint['line-dasharray'], 8, strongRadio)).toEqual([3, 2]);
    // Aloft danger moves to BAND_QUIET (z10+); ground-up danger and aloft nogo stay on BAND (z7+).
    const matchBand = (id: string, props: Record<string, unknown>) =>
      evalExpr(map.specs[id]!.filter, 8, { ...props, '$type': 'Polygon' });
    expect(matchBand('av-airspace-band', { k: 'danger', f: '3000 ft MSL', lo: 914 })).toBe(false);
    expect(matchBand('av-airspace-band-quiet', { k: 'danger', f: '3000 ft MSL', lo: 914 })).toBe(true);
    expect(matchBand('av-airspace-band', { k: 'danger', f: '0 ft GND', lo: 0 })).toBe(true);
    expect(matchBand('av-airspace-band', { k: 'nogo', f: '3000 ft MSL', lo: 914 })).toBe(true);
    expect(evalExpr(edgePaint['line-width'], 8, strongNotice)).toBeCloseTo(0.8, 6);
    expect(evalExpr(edgePaint['line-width'], 8, highCtl)).toBeCloseTo(0.8, 6);
    expect(evalExpr(edgePaint['line-width'], 12, strongCtl)).toBeCloseTo(1.6, 6);
    expect(evalExpr(edgePaint['line-width'], 12, strongNotice)).toBeCloseTo(0.8, 6);
    expect(evalExpr(edgePaint['line-width'], 12, highCtl)).toBeCloseTo(0.8, 6);

    // Edge opacity: below z8 only strong non-notice draws; from z8+ strong = 1, notice = 0.7, high-floor = 0.35.
    for (const z of [7, 7.9]) {
      expect(evalExpr(edgePaint['line-opacity'], z, strongCtl)).toBe(1);
      expect(evalExpr(edgePaint['line-opacity'], z, strongRadio)).toBe(1);
      expect(evalExpr(edgePaint['line-opacity'], z, strongNogo)).toBe(1);
      expect(evalExpr(edgePaint['line-opacity'], z, strongDanger)).toBe(1);
      expect(evalExpr(edgePaint['line-opacity'], z, strongNotice)).toBe(0);
      expect(evalExpr(edgePaint['line-opacity'], z, highCtl)).toBe(0);
    }
    for (const z of [8, 10]) {
      expect(evalExpr(edgePaint['line-opacity'], z, strongCtl)).toBe(1);
      expect(evalExpr(edgePaint['line-opacity'], z, strongNogo)).toBe(1);
      expect(evalExpr(edgePaint['line-opacity'], z, strongNotice)).toBe(0.7);
      expect(evalExpr(edgePaint['line-opacity'], z, highCtl)).toBe(0.35);
    }
  });

  it('draws over weather contours installed before it', async () => {
    const { map } = await shown(['background', 'roads', 'av-cloud-contour', 'aero-strip', 'place-city']);
    expect(map.order).toEqual(['background', 'roads', 'av-cloud-contour', ...AIRSPACE, 'aero-strip', 'place-city', 'av-airspace-point-label']);
  });

  it('puts point labels under wind, the route and the coverage seam, and reinstalls after a style load', async () => {
    const { map } = await shown([...BASEMAP, 'deck-maplibre-layer-group-before:av-seam-halo', 'av-seam-halo', 'av-route-line']);
    expect(map.order.indexOf('av-airspace-point-label')).toBe(map.order.indexOf('deck-maplibre-layer-group-before:av-seam-halo') - 1);
    map.reload([...BASEMAP, 'av-route-casing', 'av-route-line']);
    expect(map.order).toEqual(['background', 'roads', ...AIRSPACE, 'aero-strip', 'peak-minor', 'place-city', 'av-airspace-point-label', 'av-route-casing', 'av-route-line']);
  });

  it('hides while off or peeking and repaints with the theme', async () => {
    const { map, channel } = await shown();
    channel.update(view({ peeking: true }));
    expect(map.setLayoutProperty).toHaveBeenCalledWith('av-airspace-edge', 'visibility', 'none');
    map.setLayoutProperty.mockClear();
    channel.update(view({ peeking: true, airspaceVisible: false }));
    expect(map.setLayoutProperty).not.toHaveBeenCalled();
    channel.update(view({ theme: 'slate' }));
    expect(map.setLayoutProperty).toHaveBeenCalledWith('av-airspace-point-label', 'visibility', 'visible');
    expect(map.setPaintProperty).toHaveBeenCalledWith('av-airspace-edge', 'line-color', ['match', ['get', 'k'], 'nogo', '#f06bb5', 'danger', '#c084fc', '#7aa2ff']);
    channel.destroy();
    expect(map.order).toEqual(BASEMAP);
  });

  it('answers a tile the release lacks as empty, without asking for it', async () => {
    await shown();
    const fetch = vi.fn(async (url: string) => new Response(url.endsWith('tiles.json') ? JSON.stringify([66 * 128 + 45]) : new Uint8Array([1, 2, 3])));
    vi.stubGlobal('fetch', fetch);
    const tile = (x: number, y: number) => protocol.handler!({ url: `av-airspace://7/${x}/${y}` }, new AbortController());
    expect((await tile(0, 0)).data.byteLength).toBe(0);
    expect((await tile(66, 45)).data.byteLength).toBe(3);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/airspace/airspace-2026-12-14-7/tiles.json', '/airspace/airspace-2026-12-14-7/7/66/45.pbf']);
  });

  it('tells a tile that failed from an empty one: the switch hears it for the view, and a retry loads it again', async () => {
    const map = fakeMap(BASEMAP), heard: boolean[] = [];
    let bounds = { getWest: () => 6, getSouth: () => 45.5, getEast: () => 6.5, getNorth: () => 46 }, zoom = 9;
    Object.assign(map, { getBounds: () => bounds, getZoom: () => zoom });
    const channel = new AirspaceChannel(map as unknown as Map, failed => heard.push(failed));
    channel.update(view());
    await waitFor(() => expect(map.order).toContain('av-airspace-point-label'));
    let up = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('tiles.json') ? new Response(JSON.stringify([66 * 128 + 45])) : up ? new Response(new Uint8Array([1])) : new Response(null, { status: 503 })));
    const tile = (x: number, y: number, controller = new AbortController()) => protocol.handler!({ url: `av-airspace://7/${x}/${y}` }, controller);
    // A tile dropped as it leaves the view is not a failure.
    const gone = new AbortController();
    gone.abort();
    await expect(tile(66, 45, gone)).rejects.toThrow();
    expect(heard).toEqual([]);
    // A tile the release lacks is empty, not failed.
    expect((await tile(0, 0)).data.byteLength).toBe(0);
    expect(airspaceFailedIn({ west: -180, south: 84, east: -178, north: 85 })).toBe(false);
    await expect(tile(66, 45)).rejects.toThrow();
    expect(heard).toEqual([true]);
    // Out of view it doesn't count.
    bounds = { getWest: () => 20, getSouth: () => 10, getEast: () => 21, getNorth: () => 11 };
    map.on.mock.calls.filter(([event]) => event === 'moveend').forEach(([, handler]) => (handler as () => void)());
    expect(heard).toEqual([true, false]);
    bounds = { getWest: () => 6, getSouth: () => 45.5, getEast: () => 6.5, getNorth: () => 46 };
    const setTiles = vi.fn();
    (map.sources['av-airspace'] as Record<string, unknown>).setTiles = setTiles;
    // Zoomed out past the airspace (z6), failure notice and retry stay inert; both engage at z7.
    const fireMoveEnd = () => map.on.mock.calls.filter(([event]) => event === 'moveend').forEach(([, handler]) => (handler as () => void)());
    zoom = 6;
    fireMoveEnd();
    expect(heard).toEqual([true, false]);
    channel.retry();
    expect(setTiles).not.toHaveBeenCalled();
    zoom = 7;
    fireMoveEnd();
    expect(heard).toEqual([true, false, true]);
    channel.retry();
    expect(setTiles).toHaveBeenCalledWith(['av-airspace://{z}/{x}/{y}']);
    up = true;
    expect((await tile(66, 45)).data.byteLength).toBe(1);
    expect(heard.at(-1)).toBe(false);
  });

  it('refreshes Airspace once on the first raised frame even without a camera move', async () => {
    const map = fakeMap(BASEMAP);
    const terrain = { exaggeration: 0, getDrawnElevationForLngLat: vi.fn(() => 3750) };
    let moving = false;
    Object.assign(map, {
      terrain, getZoom: () => 10, isMoving: () => moving,
      getBounds: () => ({ getWest: () => 6, getEast: () => 7, getSouth: () => 45, getNorth: () => 46 })
    });
    const channel = new AirspaceChannel(map as unknown as Map);
    const offline = vi.spyOn(connection, 'constrainedNetwork').mockReturnValue(true);
    try {
      channel.update(view());
      await waitFor(() => expect(map.order).toContain('av-airspace-point-label'));
      map.emit('terrain');
      map.emit('render');
      expect(terrain.getDrawnElevationForLngLat).not.toHaveBeenCalled();
      terrain.exaggeration = 1.25;
      map.emit('terrain');
      expect(terrain.getDrawnElevationForLngLat).not.toHaveBeenCalled();
      map.emit('render');
      for (const type of ['point', 'line']) expect(JSON.stringify(map.specs[`av-airspace-${type}-label`]!.filter)).toContain('6500');
      map.setFilter.mockClear();
      map.emit('render');
      expect(terrain.getDrawnElevationForLngLat).toHaveBeenCalledTimes(25);

      moving = true;
      map.emit('terrain');
      map.emit('render');
      expect(terrain.getDrawnElevationForLngLat).toHaveBeenCalledTimes(25);
      moving = false;
      map.emit('moveend');
      expect(terrain.getDrawnElevationForLngLat).toHaveBeenCalledTimes(50);
      expect(map.setFilter).not.toHaveBeenCalled();
      map.emit('terrain');
    } finally { channel.destroy(); offline.mockRestore(); }
    map.emit('render');
    expect(terrain.getDrawnElevationForLngLat).toHaveBeenCalledTimes(50);
  });

  it('raises the strong floor threshold in high-mountain terrain with hysteresis and antimeridian support', async () => {
    expect(strongFloorM(null)).toBe(3500);
    expect(strongFloorM(NaN)).toBe(3500);
    expect(strongFloorM(-86)).toBe(3500);
    expect(strongFloorM(100)).toBe(3500);
    expect(strongFloorM(2200)).toBe(5750);
    expect(strongFloorM(3000)).toBe(6500);
    // Hysteresis deadband (150 m) prevents oscillation across 125 m bucket midpoints.
    expect(strongFloorM(130, 3500)).toBe(3500);
    expect(strongFloorM(160, 3500)).toBe(3750);
    expect(strongFloorM(130, 3750)).toBe(3750);
    expect(strongFloorM(90, 3750)).toBe(3500);
    expect(strongFloorM(2870, 6500)).toBe(6500);
    expect(strongFloorM(3130, 6500)).toBe(6500);

    const map = fakeMap(BASEMAP);
    const sampledLons: number[] = [];
    let terrainM: number | undefined = 3000;
    const terrain = {
      exaggeration: 1.25,
      getDrawnElevationForLngLat: ({ lng }: { lng: number }) => {
        sampledLons.push(lng);
        return terrainM === undefined ? undefined : terrainM * terrain.exaggeration;
      }
    };
    let bounds = { getWest: () => -107, getSouth: () => 39, getEast: () => -106, getNorth: () => 40 };
    Object.assign(map, {
      getBounds: () => bounds,
      getZoom: () => 10,
      terrain
    });
    const channel = new AirspaceChannel(map as unknown as Map);
    channel.update(view());
    await waitFor(() => expect(map.setFilter).toHaveBeenCalled());
    // 5×5 grid samples 25 points across the viewport.
    expect(sampledLons).toHaveLength(25);

    const highCtl = { k: 'ctl', lo: 4200, f: '14000 ft MSL', n: 'DENVER CTA' };
    const veryHighCtl = { k: 'ctl', lo: 7000, f: 'FL250', n: 'UPPER CTA' };
    const noticeArea = { k: 'notice', lo: 1200, f: '4000 ft MSL', n: 'GLIDING' };
    const edgePaint = map.specs['av-airspace-edge']!.paint as Record<string, unknown>;
    const haloPaint = map.specs['av-airspace-halo']!.paint as Record<string, unknown>;

    // At 3000 m terrain (strong floor = 6500 m): 4200 m floor stays strong (including its contrast halo), 7000 m stays subdued.
    expect(evalExpr(map.specs['av-airspace-band-quiet']!.filter, 10, highCtl)).toBe(true);
    expect(evalExpr(map.specs['av-airspace-band-quiet']!.filter, 10, veryHighCtl)).toBe(false);
    expect(evalExpr(edgePaint['line-opacity'], 10, highCtl)).toBe(1);
    expect(evalExpr(haloPaint['line-opacity'], 10, highCtl)).toBe(1);
    expect(evalExpr(haloPaint['line-width'], 10, highCtl)).toBeGreaterThan(evalExpr(edgePaint['line-width'], 10, highCtl) as number);
    expect(evalExpr(haloPaint['line-width'], 10, noticeArea)).toBe(1.8);
    expect(evalExpr(edgePaint['line-width'], 10, noticeArea)).toBe(0.8);
    expect(evalExpr(edgePaint['line-opacity'], 10, veryHighCtl)).toBe(0.35);
    expect(evalExpr(haloPaint['line-opacity'], 10, veryHighCtl)).toBe(0.35);
    expect(JSON.stringify(map.specs['av-airspace-line-label']!.filter)).toContain('6500');
    expect(JSON.stringify(map.specs['av-airspace-point-label']!.filter)).toContain('6500');

    // Terrain fluctuation near a bucket midpoint (2870 m vs 6500 m) does not churn filters.
    map.setFilter.mockClear();
    terrainM = 2870;
    map.emit('moveend');
    expect(map.setFilter).not.toHaveBeenCalled();

    // Unready or absent terrain must not move the edges down to sea level offline.
    const offline = vi.spyOn(connection, 'constrainedNetwork').mockReturnValue(true);
    try {
      terrain.exaggeration = 0;
      map.emit('moveend');
      await settle();
      expect(map.setFilter).not.toHaveBeenCalled();
      terrain.exaggeration = 1.25;
      terrainM = undefined;
      map.emit('moveend');
      await settle();
      expect(map.setFilter).not.toHaveBeenCalled();
    } finally { offline.mockRestore(); }

    // Antimeridian viewport samples longitudes across ±180° (never around 0°).
    sampledLons.length = 0;
    bounds = { getWest: () => 179, getSouth: () => -18, getEast: () => -179, getNorth: () => -16 };
    terrainM = 0;
    map.emit('moveend');
    expect(sampledLons).toHaveLength(25);
    expect(sampledLons.every(lon => lon >= 179 && lon <= 181)).toBe(true);
    expect(map.setFilter).toHaveBeenCalled();
    expect(evalExpr(map.specs['av-airspace-band-quiet']!.filter, 10, highCtl)).toBe(false);
    expect(evalExpr(edgePaint['line-opacity'], 10, highCtl)).toBe(0.35);
    expect(evalExpr(haloPaint['line-opacity'], 10, highCtl)).toBe(0.35);
    expect(evalExpr(haloPaint['line-opacity'], 7, highCtl)).toBe(0);

    // A ridge in the visible copy east of 180° still counts.
    terrain.getDrawnElevationForLngLat = ({ lng }) => lng > 180 ? 3750 : 0;
    map.emit('moveend');
    expect(evalExpr(edgePaint['line-opacity'], 10, highCtl)).toBe(1);
    expect(evalExpr(edgePaint['line-opacity'], 10, veryHighCtl)).toBe(0.35);
    channel.destroy();
  });

  it('fetches coarse z6 DEM tiles with cancellation, caches them, respects constrainedNetwork and terrainHidden, and retains floor on offline failure', async () => {
    const tile2800 = new Int16Array(DEM_TILE_SIZE * DEM_TILE_SIZE).fill(2800);
    const decodeSpy = vi.spyOn(terrain, 'decodeTerrarium').mockResolvedValue(tile2800);
    const constrainedSpy = vi.spyOn(connection, 'constrainedNetwork').mockReturnValue(false);
    let fetchOk = true;
    const signals: AbortSignal[] = [];
    const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return fetchOk ? new Response(new Uint8Array([1])) : new Response(null, { status: 503 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const map = fakeMap([...BASEMAP, 'terrain-relief']);
      map.specs['terrain-relief'] = { id: 'terrain-relief', layout: { visibility: 'none' } };
      let bounds = { getWest: () => 169.5, getSouth: () => -44.7, getEast: () => 170.5, getNorth: () => -43.7 };
      Object.assign(map, { getBounds: () => bounds, getZoom: () => 9 });
      const channel = new AirspaceChannel(map as unknown as Map);
      channel.update(view());
      await waitFor(() => expect(map.order).toContain('av-airspace-point-label'));
      // While terrain-relief is hidden at startup, no DEM fetch runs.
      expect(fetchSpy).not.toHaveBeenCalled();

      // Revealing terrain-relief triggers the z6 DEM fetch.
      map.setLayoutProperty('terrain-relief', 'visibility', 'visible');
      map.emit('styledata');
      await waitFor(() => expect(map.setFilter).toHaveBeenCalled());
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(String(fetchSpy.mock.calls[0]![0])).toContain('/6/');
      // 2800 m rounds to 2750 m → strong floor 6250 m.
      expect(JSON.stringify(map.specs['av-airspace-line-label']!.filter)).toContain('6250');

      // Failed/offline DEM fetch over a new region retains the last known floor (6250 m) instead of collapsing to 3500 m.
      map.setFilter.mockClear();
      fetchOk = false;
      bounds = { getWest: () => -107, getSouth: () => 39, getEast: () => -106, getNorth: () => 40 };
      map.emit('moveend');
      await settle();
      expect(map.setFilter).not.toHaveBeenCalled();
      expect(JSON.stringify(map.specs['av-airspace-line-label']!.filter)).toContain('6250');

      // constrainedNetwork() skips uncached fetches.
      fetchSpy.mockClear();
      fetchOk = true;
      constrainedSpy.mockReturnValue(true);
      bounds = { getWest: () => 44, getSouth: () => 40, getEast: () => 45, getNorth: () => 41 };
      map.emit('moveend');
      await settle();
      expect(fetchSpy).not.toHaveBeenCalled();

      // Hiding the layer aborts an in-flight DEM fetch.
      constrainedSpy.mockReturnValue(false);
      let aborted = false;
      fetchSpy.mockImplementationOnce((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { aborted = true; reject(new DOMException('aborted', 'AbortError')); }, { once: true });
      }));
      map.emit('moveend');
      await settle();
      channel.update(view({ airspaceVisible: false }));
      expect(aborted).toBe(true);
      channel.destroy();
    } finally {
      decodeSpy.mockRestore();
      constrainedSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
