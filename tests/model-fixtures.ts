import { getProduct, PRODUCTS } from '@av/contracts/models';
import { regularLatLonGridSchema, type LayerId } from '@av/contracts';
import models from '../scripts/fixtures/source-models.json' with { type: 'json' };

function source(protocol: keyof typeof models) {
  const product = getProduct(models[protocol]);
  if (!product || product.upstream.protocol !== protocol) throw new Error(`Missing ${protocol} test source`);
  const { auxSurface: _auxSurface, auxLevels: _auxLevels, ...upstream } = product.upstream as Record<string, unknown>;
  const layers: LayerId[] = ['usable-lift-msl', 'usable-lift-agl', ...(protocol === 'indexed-grib2' ? ['precip-rate' as const] : [])];
  const capabilities = { ...product.capabilities, daylightFrames: protocol === 'split-grib2' ? 'regional-daylight' as const : 'all-hours' as const };
  const frameHours = Array.from({ length: 24 }, (_, index) => index + 1);
  // The fixture redefines its frames, so the source model's map end, interval change and tail shards do not apply.
  return { ...product, layers, upstream, capabilities, frameHours, freshness: { ...product.freshness, minHorizonHours: 6 }, mapEndHour: undefined, intervalChange: undefined, tailFramesPerShard: undefined,
    forecast: { ...product.forecast, hours: frameHours, mapEndHour: undefined, intervalChange: undefined, tailFramesPerShard: undefined } };
}

export const INDEXED_PRODUCT = source('indexed-grib2');
export const SPLIT_PRODUCT = source('split-grib2');
export const INDEXED_GRID = regularLatLonGridSchema.parse(INDEXED_PRODUCT.grid);
export const SPLIT_GRID = regularLatLonGridSchema.parse(SPLIT_PRODUCT.grid);

/** The first product of each grid kind and upstream protocol, for checks that do not branch on the model. */
export const REPRESENTATIVE_PRODUCTS = PRODUCTS.filter((product, index) =>
  PRODUCTS.findIndex(other => other.grid.kind === product.grid.kind && other.upstream.protocol === product.upstream.protocol) === index);
