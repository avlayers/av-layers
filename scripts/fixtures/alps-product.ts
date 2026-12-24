import type { ProductDefinition } from '@av/contracts';
import { OFFLINE_PRODUCT } from '@av/contracts/fixture-product';
import { DEFAULT_PRODUCT } from '@av/contracts/models';

/** Pressures of the levels, hPa, and the last hour after the start. */
export const ALPS_LEVELS = [925, 900, 875, 850, 825, 800, 775, 750, 700, 650, 600, 550, 500, 450, 400, 350] as const;
const STEP = 0.0625;
const SIDE = 25;
const LAST = 66;
/** One degree of the Alps as a model of its own: every layer the site's default model has, on a small grid. */
export const ALPS_PRODUCT: ProductDefinition = {
  ...OFFLINE_PRODUCT,
  id: 'alps-sample-fixture-v1',
  coverageDescription: 'One degree of the Alps with a week of invented weather.',
  bounds: [10.75, 46.75, 12.25, 48.25],
  grid: {
    kind: 'regular-latlon',
    width: SIDE,
    height: SIDE,
    earthRadiusM: 6371229,
    lon0: 10.75,
    lat0: 48.25,
    dx: STEP,
    dy: -STEP,
    wrapLongitude: false
  },
  coverageId: 'alps-sample-fixture',
  maxNativeZoom: 6,
  terrainSubdivisionFactor: 5,
  frameHours: Array.from({ length: LAST }, (_, i) => i + 1),
  layers: DEFAULT_PRODUCT.layers,
  capabilities: { verticalCoordinate: 'isobaric', maxVerticalLevels: ALPS_LEVELS.length, daylightFrames: 'all-hours' }
};
