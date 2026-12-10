import { FieldMapSource, sampleFieldAt, type GeoPoint, type PinnedBuild } from '@av/client';
import { WindDataCache } from '@av/client/wind';
import { withinGeographicBounds } from '@av/contracts/geometry';
import { viewCovers, type LiftView } from '../lift-map/lift-map-overlay';
import { traceMark } from '../../platform/trace';
import { spotKey } from './saved-places';
import { launchGustKmh, type GustReader } from './site-hazards';

/** Map reads of the launch gust for `sites` (by `spotKey`) in `view`; 'unavailable' where the hour has no gust field. */
export type GustLoad = (build: PinnedBuild, frame: string, view: LiftView, sites: readonly GeoPoint[], signal: AbortSignal) => Promise<ReadonlyMap<string, number> | 'unavailable'>;

/** Gust chunks' own cache, so a background read evicts only older gust chunks: one z6 view (85 tiles of 12 KiB) and its layouts. */
const GUST_CACHE_BYTES = 2 * 1024 * 1024, GUST_CACHE_ENTRIES = 256;

/**
 * Reads launches' gust from the map's gust field at native cells, in the background. Each read is its upper bound, half a
 * storage step over the middle (and a hair for rounding), so a map fit is never greener than `/samples`' (see README).
 */
export function launchGust(options: ConstructorParameters<typeof FieldMapSource>[0]): GustReader {
  const source = new FieldMapSource({ ...options, cache: new WindDataCache(GUST_CACHE_BYTES, GUST_CACHE_ENTRIES, options.budget) });
  return gustReader(async (build, frame, view, sites, signal) => {
    const mosaic = await source.load({ build, frame, layer: 'wind-gust-10m', bounds: view.bounds, metresPerPixel: view.metresPerPixel, priority: 'background', signal });
    if (mosaic === 'unavailable') return mosaic;
    const hour = build.manifest.frames.find(item => item.id === frame)!, read = new Map<string, number>();
    try {
      for (const site of sites) {
        const mps = withinGeographicBounds(site.lat, site.lon, view.bounds) ? sampleFieldAt(mosaic, build, site.lat, site.lon) : null;
        if (mps !== null) read.set(spotKey(site), launchGustKmh(mps + 0.5 / mosaic.scale + 1e-9, build, hour));
      }
    } finally { mosaic.release(); }
    return read;
  });
}

/**
 * The reads at the hour on screen: an entry per launch in view once read, null where the map gives none (or the read
 * failed), so a launch it cannot read does not read again until the view moves past the loaded box.
 */
export function gustReader(load: GustLoad): GustReader {
  const gusts = new Map<string, number | null>(), gustless = new Set<string>();
  let loaded: LiftView | null = null, reported = -1;
  return {
    want: ({ view, visible }) => visible.some(site => !gusts.has(spotKey(site)))
      || !(loaded && viewCovers(loaded, view)) && visible.some(site => gusts.get(spotKey(site)) === null),
    waits: build => !gusts.size && !gustless.has(build.manifest.buildId),
    gust: id => gusts.get(id),
    clear() { gusts.clear(); loaded = null; },
    async read(build, frame, { view, sites, visible }, signal) {
      const values = await load(build, frame, view, sites, signal).catch(() => null), id = build.manifest.buildId;
      if (signal.aborted) return;
      loaded = view;
      gustless.delete(id);
      // The last few builds whose hour had no gust field: switching between models does not wait again.
      if (values === 'unavailable') { gustless.add(id); if (gustless.size > 4) gustless.delete(gustless.values().next().value!); }
      else if (values) for (const [key, kmh] of values) gusts.set(key, kmh);
      for (const site of visible) if (!gusts.has(spotKey(site))) gusts.set(spotKey(site), null);
    },
    report({ since, demotions }, { frame, buildId }, inView, placed, final) {
      if (reported === since) return;
      let visible = 0, fitFinal = 0;
      placed.forEach((site, id) => {
        if (!site?.wind || !inView(site)) return;
        visible++;
        if (final(id)) fitFinal++;
      });
      reported = since;
      traceMark('av:launches', { frame, layer: null, buildId: buildId ?? null, launches: { visible, fitFinal, msToFinal: Date.now() - since, ...(import.meta.env.DEV ? { demotions: demotions ?? 0 } : {}) } });
    }
  };
}
