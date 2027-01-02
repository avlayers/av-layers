/** Non-fetching live `layerLack` checks across models, coarse grids, `mapUntil`, zoom cutoffs, offline, and cache. */
import { describe, expect, it, vi } from 'vitest';
import { computeFreshness } from '@av/contracts/publication';
import type { LayerId } from '@av/contracts/layers';
import { squareAround, xy, type Box } from '@av/pilot';
import { fixtureLatest, fixtureManifestV5 } from '../../../../../tests/forecast-fixture.ts';
import { answerOf, mapSourceWith } from '../../../test/mapsource.ts';
import { utcDay } from '../../../test/xc.ts';
import { until } from '../../../test/until.ts';
import { blank, lackOf, LOADING, unserved, valueOf } from '../../reading.ts';
import { createLiveFeed } from '../index.ts';
import { windAtHeight } from './winds.ts';

const API = 'https://api.test';
const PLACE = { lat: 47.1, lon: 11.3 };
const AT = xy(PLACE.lat, PLACE.lon);
const VIEW: Box = squareAround(AT, 300);
const EUROPE: Box = [...xy(60, -5), ...xy(40, 25)];
const BASE_LAYERS: readonly LayerId[] = [
  'usable-lift-msl',
  'usable-lift-agl',
  'thermal-velocity',
  'surface-lcl-msl',
  'star-rating',
  'bl-w',
  'bl-convergence',
  'wind-gust-10m',
  'precip-rate',
  'cape-jkg',
  'cloud-cover-total',
  'mslp-hpa',
  'sfc-temp-c'
];

async function setupFeed(opts: { airspace?: string; iconLayers?: readonly LayerId[]; stored?: boolean } = {}) {
  const icon = fixtureManifestV5({
    model: 'icon-eu',
    layers: [...(opts.iconLayers ?? BASE_LAYERS)],
    mapFrameCount: 2
  });
  const gfs = fixtureManifestV5({
    model: 'gfs',
    layers: [...BASE_LAYERS, 'visibility'],
    mapFrameCount: 2
  });
  const now = Date.parse(icon.createdAt) + 60_000;
  const rowOf = (m: typeof icon, nominalDxMeters: number) => ({
    model: m.model,
    available: true as const,
    bounds: m.descriptors.bounds,
    cycle: m.cycle,
    latestBuildId: m.buildId,
    expiresAt: m.expiresAt,
    nominalDxMeters,
    freshness: computeFreshness(m, now)
  });
  const catalog = { models: [rowOf(icon, 7000), rowOf(gfs, 25_000)] };
  const headers = opts.stored ? { 'x-av-device': '1' } : undefined;
  const fetched: string[] = [];
  const fetchImpl = vi.fn<typeof fetch>(async input => {
    const url = input instanceof Request ? input.url : String(input);
    fetched.push(url);
    if (url.endsWith('/v1/catalog')) return Response.json(catalog, { headers });
    if (url.includes('/v1/models/icon-eu/latest')) return Response.json(fixtureLatest(icon, API), { headers });
    if (url.includes('/v1/models/gfs/latest')) return Response.json(fixtureLatest(gfs, API), { headers });
    if (url.includes('/sample')) {
      return Response.json({
        frames: [
          {
            id: icon.frames[0]!.id,
            validTime: icon.frames[0]!.validTime,
            layers: { 'sfc-temp-c': { status: 'valid', value: 18 } }
          }
        ]
      });
    }
    if (url.endsWith('/airspace/r1/tiles.json')) return Response.json([]);
    if (opts.stored && url.includes('/xc/')) return new Response(null, { status: 404, headers: { 'x-av-miss': '1' } });
    return new Response(null, { status: 404 });
  });
  const live = createLiveFeed({
    api: API,
    airspace: opts.airspace ?? 'r1',
    fetch: fetchImpl,
    now: () => now
  });
  await vi.waitFor(
    () => {
      expect(live.runs(PLACE)).toMatchObject({ state: 'ready' });
      expect(valueOf(live.runs(PLACE))?.length).toBe(2);
      expect(live.layerLack('airspace', Date.parse(icon.frames[0]!.validTime), EUROPE, { model: null })).not.toBe(
        LOADING
      );
    },
    { interval: 10, timeout: 5000 }
  );
  fetched.length = 0;
  return {
    live,
    fetched,
    shownMs: Date.parse(icon.frames[0]!.validTime),
    unmappedMs: Date.parse(icon.frames[2]!.validTime)
  };
}

describe('live Feed.layerLack', () => {
  it('checks model layers, coarse grids, mapUntil, zoom cutoffs, and cached airspace with zero network requests', async () => {
    const { live, fetched, shownMs, unmappedMs } = await setupFeed();
    try {
      /* Auto model: visibility falls back to GFS, convergence uses fine ICON-EU */
      expect(live.layerLack('sight', shownMs, VIEW, { model: null })).toBe(LOADING);
      expect(live.layerLack('meeting', shownMs, VIEW, { model: null })).toBe(LOADING);
      expect(live.layerLack('pressure', shownMs, VIEW, { model: null })).toBe(LOADING);
      expect(live.layerLack('wind', shownMs, VIEW, { model: null })).toBe(LOADING);
      expect(live.layerLack('xc', shownMs, VIEW, { model: null })).toBe(LOADING);

      /* Pinned ICON-EU: visibility is unserved, convergence is available */
      expect(live.layerLack('sight', shownMs, VIEW, { model: 'icon-eu' })).toEqual(unserved('layer'));
      expect(live.layerLack('meeting', shownMs, VIEW, { model: 'icon-eu' })).toBe(LOADING);

      /* Pinned GFS: visibility is available, convergence is unserved on coarse 25 km grid */
      expect(live.layerLack('sight', shownMs, VIEW, { model: 'gfs' })).toBe(LOADING);
      expect(live.layerLack('meeting', shownMs, VIEW, { model: 'gfs' })).toEqual(unserved('meeting'));

      /* Beyond mapUntil horizon (frame index 2 >= mapFrameCount 2): weather layers/lines/xc return map-days */
      expect(live.layerLack('climb', unmappedMs, VIEW, { model: null })).toEqual(unserved('map-days'));
      expect(live.layerLack('pressure', unmappedMs, VIEW, { model: null })).toEqual(unserved('map-days'));
      expect(live.layerLack('xc', unmappedMs, VIEW, { model: null })).toEqual(unserved('map-days'));
      /* Noon in Mongolia has maps, so Day mode has its run, as on the map. */
      const mongolia = squareAround(xy(47, 100), 300);
      await vi.waitFor(() =>
        expect(live.layerLack('xc', unmappedMs, mongolia, { model: null })).toEqual(unserved('map-days'))
      );
      expect(live.layerLack('xc', unmappedMs, mongolia, { model: null }, 0, undefined, utcDay(shownMs))).toBe(LOADING);

      /* Zoom cutoffs for airspace and ridge without fetching tiles */
      expect(live.layerLack('airspace', shownMs, VIEW, { model: null })).toBe(LOADING);
      expect(live.layerLack('airspace', shownMs, EUROPE, { model: null })).toEqual(blank('outside'));
      expect(live.layerLack('ridge', shownMs, EUROPE, { model: null })).toEqual(blank('outside'));

      /* Offline check reports offline for uncached items with zero fetches */
      const offline = new Proxy(live, { get: (o, k) => (k === 'online' ? false : Reflect.get(o, k)) });
      expect(offline.layerLack('climb', shownMs, VIEW, { model: null })).toEqual(blank('offline'));
      expect(offline.layerLack('airspace', shownMs, VIEW, { model: null })).toEqual(blank('offline'));
      expect(offline.layerLack('xc', shownMs, VIEW, { model: null })).toEqual(blank('offline'));

      /* ZERO network requests were initiated by any layerLack call */
      expect(fetched).toEqual([]);

      /* Once airspace tiles.json is cached (empty), offline layerLack reports available (null) with zero fetches */
      await until(() => {
        expect(live.airspace(VIEW).state).toBe('ready');
      });
      fetched.length = 0;
      expect(offline.layerLack('airspace', shownMs, VIEW, { model: null })).toBeNull();
      expect(fetched).toEqual([]);
    } finally {
      live.dispose();
    }
  });

  it('reports missing airspace release and missing ridge gusts, and leaves stored-run XC unread offline until a device-miss', async () => {
    const { live, fetched, shownMs } = await setupFeed({
      airspace: '',
      iconLayers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'sfc-temp-c'],
      stored: true
    });
    try {
      const offline = new Proxy(live, { get: (o, k) => (k === 'online' ? false : Reflect.get(o, k)) });
      expect(live.layerLack('airspace', shownMs, VIEW, { model: null })).toEqual(blank('failed'));
      expect(live.layerLack('ridge', shownMs, VIEW, { model: 'icon-eu' })).toEqual(unserved('layer'));
      /* Offline on a stored run, XC Reach is NOT badged offline before an actual read */
      expect(live.layerLack('xc', shownMs, VIEW, { model: null })).toBe(LOADING);
      expect(offline.layerLack('xc', shownMs, VIEW, { model: null })).toBe(LOADING);
      expect(fetched).toEqual([]);

      /* Once an actual read hits 404 x-av-miss (device-miss), offline layerLack surfaces blank('offline') */
      await until(() => {
        expect(
          live.xc({ shape: 'open', window: 'hour', polar: 'pg-sport' }, shownMs, VIEW, { model: null }, utcDay(shownMs))
        ).toEqual(blank('offline'));
      });
      fetched.length = 0;
      expect(offline.layerLack('xc', shownMs, VIEW, { model: null })).toEqual(blank('offline'));
      expect(fetched).toEqual([]);
    } finally {
      live.dispose();
    }
  });

  it('distinguishes cached wind altitudes offline so surface does not satisfy msl3000 and vice versa', async () => {
    vi.useFakeTimers();
    try {
      const surface = { kind: 'surface' } as const;
      const msl3000 = { kind: 'sea', metres: 3000 } as const;
      const box: Box = [195_000, 129_000, 196_000, 130_000];
      const choice = { model: null } as const;

      /* Cache surface wind only: offline peek reports surface available (null) and msl3000 offline */
      const first = mapSourceWith({ wind: () => [5, 0] });
      const loadedSurface = await answerOf(() => windAtHeight(first.maps, surface, 0, { box, step: 0 }, choice));
      expect(loadedSurface.state).toBe('ready');
      expect(
        first.requests.peek(() => lackOf(windAtHeight(first.maps, surface, 0, { box, step: 0 }, choice)), false)
      ).toBeNull();
      expect(
        first.requests.peek(() => lackOf(windAtHeight(first.maps, msl3000, 0, { box, step: 0 }, choice)), false)
      ).toEqual(blank('offline'));

      /* Cache msl3000 wind only: offline peek reports msl3000 available (null) and surface offline */
      const second = mapSourceWith({ wind: () => [5, 0] });
      const loadedAloft = await answerOf(() => windAtHeight(second.maps, msl3000, 0, { box, step: 0 }, choice));
      expect(loadedAloft.state).toBe('ready');
      expect(
        second.requests.peek(() => lackOf(windAtHeight(second.maps, msl3000, 0, { box, step: 0 }, choice)), false)
      ).toBeNull();
      expect(
        second.requests.peek(() => lackOf(windAtHeight(second.maps, surface, 0, { box, step: 0 }, choice)), false)
      ).toEqual(blank('offline'));
    } finally {
      vi.useRealTimers();
    }
  });
});
