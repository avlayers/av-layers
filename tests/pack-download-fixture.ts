import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import { TILE_EXTENT, TILE_ZOOM } from '@av/contracts/airspace';
import type { GeographicBounds } from '@av/contracts/geometry';
import { encodeRoutePack, joinRoutePacks, ROUTE_LAYERS, ROUTE_PACKS_MAX_BYTES, routePackCells, routePackDataBytes, routePackDays, routePackLayout, routePackSurface } from '@av/contracts/route-pack';
import { fieldStrides, liftOverviewStrides, overviewStrides, type FrameLayout } from '@av/contracts/wind-data';
import { packTiles } from '@av/client/pack-plan';
import { renderedFrames } from '@av/contracts/publication';
import { fixturePointSample, fixtureProfileResponse } from './client-point-fixture';
import { fixtureLatest, fixtureManifestV5 } from './forecast-fixture';

export const API = 'https://api.test';
export const BOUNDS: GeographicBounds = [6, 45, 7, 46];
export const A = '20261030T000000Z-00000000-0000-4000-8000-000000000000';
export const B = '20261030T060000Z-11111111-1111-4111-8111-111111111111';
export const NOW = Date.parse('2026-10-30T00:30:00.000Z');
export const sha = 'a'.repeat(64);
export const live = new AbortController().signal;

const shards = [{ bytes: 1, count: 1 }];
export const manifests = new Map<string, ReturnType<typeof fixtureManifestV5>>();

export const manifestOf = (buildId: string, cycle = '2026-10-30T00:00:00.000Z') =>
  manifests.get(buildId) ?? manifests.set(buildId, fixtureManifestV5({ buildId, cycle, mapData: { sha256: sha, bytes: 100 } })).get(buildId)!;

export const gridsOf = (manifest: ReturnType<typeof manifestOf>) => ({
  native: manifest.surfaces.find(surface => surface.kind === 'native')!.grid,
  fine: manifest.surfaces.find(surface => surface.kind === 'fine')!.grid
});

export const layoutOf = (manifest: ReturnType<typeof manifestOf>): FrameLayout => {
  const { native, fine } = gridsOf(manifest);
  return {
    version: 6, levels: 4, tileSize: 16, fineTileSize: 64, wind: shards, fine: shards,
    overview: overviewStrides(native).map(stride => ({ stride, shards })),
    lift: liftOverviewStrides(fine).map(stride => ({ stride, shards })),
    fields: [{ layer: 'precip-rate', scale: 100, offset: 0, levels: fieldStrides(native).map(stride => ({ stride })), shards }]
  };
};

/** Settings of an app that keeps none. */
export const NO_SETTINGS = { read: () => null, write: () => {} };

/** `caches` held in memory. */
export function cacheStorage() {
  const stores = new Map<string, Map<string, Response>>();
  const bodies = new WeakMap<Response, Promise<ArrayBuffer>>();
  const storage = {
    stores,
    open: async (name: string) => {
      const store = stores.get(name) ?? stores.set(name, new Map()).get(name)!;
      return {
        // Materialize an independent Response per match, as Cache Storage does (avoiding tee-cancel deadlocks and nested tee chains).
        match: async (url: string) => {
          const hit = store.get(url);
          if (!hit) return undefined;
          let pending = bodies.get(hit);
          if (!pending) bodies.set(hit, pending = hit.clone().arrayBuffer());
          const body = await pending;
          return Object.defineProperty(new Response(body.byteLength ? body : null, hit), 'url', { value: hit.url });
        },
        // Reads the body, as a browser's cache does.
        put: async (url: string, response: Response) => { store.set(url, Object.defineProperty(new Response(response.body ? await response.arrayBuffer() : null, response), 'url', { value: response.url })); },
        keys: async () => [...store.keys()].map(url => ({ url })),
        delete: async (url: string) => store.delete(url)
      } as unknown as Cache;
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name)
  };
  return storage as typeof storage & CacheStorage;
}

/** The byte a chunk of a frame is filled with. */
export const chunkFill = (frame: number, tile: number): number => (frame * 37 + tile) % 251;

/** A contract-valid route pack of no layers for `block` and `day` of `manifest`. */
export const routePackBytes = (
  buildId: string,
  block: string,
  day: string | number,
  version: 1 | 2 = 2,
  manifest: Parameters<typeof routePackLayout>[0] = manifestOf(buildId)
): Uint8Array<ArrayBuffer> => {
  const coords = block.split(',').map(Number) as [number, number];
  const layout = routePackLayout(manifest)!;
  const [columns, rows] = routePackCells(layout.grid, coords);
  return encodeRoutePack({
    version,
    buildId,
    block: coords,
    columns,
    rows,
    frames: layout.days[Number(day)]!,
    layers: [],
    scales: [],
    values: new Int16Array(0),
    flags: new Uint8Array(0)
  }) as Uint8Array<ArrayBuffer>;
};

/** `parts` end to end. */
const join = (parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const body = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { body.set(part, at); at += part.length; }
  return body;
};

interface PackNetworkState {
  buildId: string;
  packs?: boolean;
  series?: number;
  routePacks?: boolean | 'swapped' | 'none';
  area?: { bounds: GeographicBounds; detail: GeographicBounds[] };
  cycle?: string;
  catalog?: unknown[];
  rolledBackFrom?: string[];
  activation?: [number, number];
  fail?: (url: string) => boolean;
  status?: (url: string) => number | undefined;
}

/** A listed z7 airspace tile inside BOUNDS. */
const airspace = new GeoJSONVT({
  type: 'Feature',
  properties: { id: 'ctr', k: 'ctl', c: 'D', s: 'CTR', n: 'Airport', f: '0 ft GND', t: '5000 ft MSL', lo: 0, r: 5000 },
  geometry: { type: 'Polygon', coordinates: [[[6.5, 45.5], [6.6, 45.5], [6.6, 45.6], [6.5, 45.5]]] }
}, { maxZoom: TILE_ZOOM, extent: TILE_EXTENT });
const zone = fromGeojsonVt({ area: airspace.getTile(TILE_ZOOM, 66, 45)! }, { version: 2, extent: TILE_EXTENT });

/** An API with one model whose latest run is `buildId`, and the basemap hosts. Counts requests by URL. */
export function createPackNetwork(tileJsonUrl: string) {
  return function network(state: PackNetworkState) {
    const seen: string[] = [], past: string[] = [];
    // The chunks of each run over the network's area, planned once.
    const plans = new WeakMap<object, ReturnType<typeof packTiles>>();
    const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      seen.push(url);
      if (init?.cache === 'no-store') past.push(url);
      if (state.fail?.(url)) throw new TypeError('Failed to fetch');
      const status = state.status?.(url);
      if (status) return new Response(null, { status });
      const manifest = manifestOf(state.buildId, state.cycle), root = `${API}/v1/models/gfs/runs/${state.buildId}`;
      if (url === `${API}/v1/catalog`) return Response.json({ models: state.catalog ?? [{ model: 'gfs', available: true, nominalDxMeters: 27_800, bounds: [-180, -55, 180, 65], latestBuildId: state.buildId }] });
      if (url === `${API}/v1/models/gfs/latest?expand=manifest`) {
        const latest = fixtureLatest(manifest, API);
        return Response.json({ ...latest, pointer: { ...latest.pointer, rolledBackFrom: state.rolledBackFrom, activation: state.activation } });
      }
      if (url === `${root}/data-layout`) return Response.json(layoutOf(manifest));
      const frames = manifest.frames.map(frame => frame.id);
      const tiles = () => plans.get(manifest) ?? plans.set(manifest, packTiles(layoutOf(manifest), gridsOf(manifest), state.area?.bounds ?? BOUNDS, { detail: state.area?.detail })).get(manifest)!;
      const span = (frame: string, kind: string, first: number, last: number): Uint8Array<ArrayBuffer> => {
        const bytes = tiles().find(tile => tile.kind === kind)!.bytes, body = new Uint8Array((last - first + 1) * bytes);
        for (let tile = first; tile <= last; tile++) body.fill(chunkFill(frames.indexOf(frame), tile), (tile - first) * bytes, (tile - first + 1) * bytes);
        return body;
      };
      // A run with a series copy, which never holds native wind: fine in windows of `state.series` frames and the other kinds in twice as many, each chunk as its frames in order.
      const size = (kind: string) => state.series! * (kind === 'fine' ? 1 : 2);
      if (state.series && url === `${root}/series`) return Response.json({ frames, kinds: [...new Set(tiles().map(tile => tile.kind))].filter(kind => kind !== 'wind').map(kind => ({ kind, chunkBytes: tiles().find(tile => tile.kind === kind)!.bytes, chunks: Math.max(...tiles().filter(tile => tile.kind === kind).map(tile => tile.tile)) + 1, window: size(kind) })) });
      const windowed = /\/series\/pack\?runs=(.+)$/.exec(url);
      if (state.series && url.startsWith(root) && windowed) {
        const runs = windowed[1]!.split(',').map(run => {
          const [kind, window, chunks] = run.split(':') as [string, string, string], [first, last = first] = chunks.split('-').map(Number) as [number, number?];
          const within = frames.slice(Number(window) * size(kind), (Number(window) + 1) * size(kind));
          return kind === 'wind' || !within.length ? null : join(Array.from({ length: last - first + 1 }, (_, i) => within.map(frame => span(frame, kind, first + i, first + i))).flat());
        });
        // The API's limits: 32 runs, a 2,048-character query, 512 KiB; and no native wind or window past the last.
        if (windowed[1]!.length > 2048 || windowed[1]!.split(',').length > 32 || runs.reduce((sum, run) => sum + (run?.length ?? 1), 0) > 512 * 1024) return Response.json({ title: 'invalid-parameter' }, { status: 400 });
        return runs.includes(null) ? Response.json({ title: 'unknown-resource' }, { status: 404 }) : new Response(join(runs as Uint8Array[]));
      }
      const pack = /\/data\/([^/]+)\/pack\?spans=(.+)$/.exec(url);
      if (url.startsWith(root) && pack) {
        // A frame pack is 404 when the API has no such route, or lacks any span it names.
        const spans = pack[2]!.split(',').map(item => /^([a-z0-9-]+):(\d+)(?:-(\d+))?$/.exec(item)!), urls = spans.map(item => `${root}/data/${pack[1]}/${item[1]}/${item[2]}${item[3] ? `-${item[3]}` : ''}`);
        // What a test says of a span holds for the pack that names it.
        if (urls.some(item => state.fail?.(item))) throw new TypeError('Failed to fetch');
        const refused = urls.map(item => state.status?.(item)).find(Boolean);
        if (state.packs === false) return Response.json({ title: 'not-found' }, { status: 404 });
        if (refused) return Response.json({ title: 'unknown-resource' }, { status: refused });
        return new Response(join(spans.map(item => span(pack[1]!, item[1]!, Number(item[2]), Number(item[3] ?? item[2])))));
      }
      const chunk = /\/data\/([^/]+)\/([a-z0-9-]+)\/(\d+)(?:-(\d+))?$/.exec(url);
      if (url.startsWith(root) && chunk) return new Response(span(chunk[1]!, chunk[2]!, Number(chunk[3]), Number(chunk[4] ?? chunk[3])));
      if (url.startsWith(`${root}/data/`)) return Response.json({ frame: url });
      // Route packs, alone and (`state.routePacks`) several of a day together, at most 8, each as its length and its bytes.
      const routePack = (block: string, day: string, version: 1 | 2) => routePackBytes(state.buildId, block, day, version, manifest);
      const alone = /\/route-pack\?block=(\d+,\d+)&day=(\d+)(&version=2)?$/.exec(url), together = /\/route-packs\?blocks=([\d,;]+)&day=(\d+)(&version=2)?$/.exec(url);
      if (state.routePacks !== 'none' && url.startsWith(root) && alone) return new Response(routePack(alone[1]!, alone[2]!, alone[3] ? 2 : 1));
      if (state.routePacks && state.routePacks !== 'none' && url.startsWith(root) && together) {
        const blocks = together[1]!.split(';'), version: 1 | 2 = together[3] ? 2 : 1;
        // The API's limits: 8 different blocks, of 512 KiB of values together.
        const grid = routePackSurface(manifest.surfaces)!.grid, count = routePackDays(renderedFrames(manifest), grid)[Number(together[2])]![1], layers = ROUTE_LAYERS.filter(layer => manifest.layers.includes(layer)).length;
        const bytes = blocks.reduce((sum, block) => { const [across, down] = routePackCells(grid, block.split(',').map(Number) as [number, number]); return sum + routePackDataBytes(layers, count, across * down); }, 0);
        if (blocks.length > 8 || new Set(blocks).size !== blocks.length || bytes > ROUTE_PACKS_MAX_BYTES) return Response.json({ title: 'invalid-parameter' }, { status: 400 });
        if (state.routePacks === 'swapped') blocks.reverse();
        return new Response(joinRoutePacks(blocks.map(block => routePack(block, together[2]!, version))));
      }
      if (url.startsWith(`${root}/sample?`)) return Response.json(fixturePointSample({ manifest, templates: {}, expiresAtMs: Date.parse(manifest.expiresAt) }, url));
      if (url.startsWith(`${root}/profile?`)) return Response.json(fixtureProfileResponse({ manifest, templates: {}, expiresAtMs: Date.parse(manifest.expiresAt) }, url));
      if (url === tileJsonUrl) return Response.json({ tiles: ['https://tiles.test/v1/{z}/{x}/{y}.pbf'], maxzoom: 14 });
      if (url.startsWith(API)) return new Response(null, { status: 404 });
      if (url.includes('/airspace/') && url.includes('.pbf')) return new Response(zone.slice().buffer);
      return new Response('asset');
    };
    return { fetchImpl, seen, past };
  };
}
