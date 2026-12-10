import { FieldMapSource, sampleFieldAt } from '@av/client';
import { spotKey } from './saved-places';
import { launchGustKmh, type GustLoader } from './site-hazards';

/**
 * Reads launches' gust from the map's gust field at native cells, in the background. Each read is its upper bound, half a
 * storage step over the middle (and a hair for rounding), so a map fit is never greener than `/samples`' (see README).
 */
export function launchGust(options: ConstructorParameters<typeof FieldMapSource>[0]): GustLoader {
  const source = new FieldMapSource(options);
  return async (build, frame, view, sites, signal) => {
    const mosaic = await source.load({ build, frame, layer: 'wind-gust-10m', bounds: view.bounds, metresPerPixel: view.metresPerPixel, priority: 'background', signal });
    if (mosaic === 'unavailable') return mosaic;
    const hour = build.manifest.frames.find(item => item.id === frame)!, read = new Map<string, number>();
    try {
      for (const site of sites) {
        const mps = sampleFieldAt(mosaic, build, site.lat, site.lon);
        if (mps !== null) read.set(spotKey(site), launchGustKmh(mps + 0.5 / mosaic.scale + 1e-9, build, hour));
      }
    } finally { mosaic.release(); }
    return read;
  };
}
