import type { ProductDefinition } from '@av/contracts';
import { OFFLINE_PRODUCT } from '@av/contracts/fixture-product';
import { DEFAULT_PRODUCT } from '@av/contracts/models';

/** Pressures of the levels, hPa, the last hour after the start, and the last one with a map. */
export const ALPS_LEVELS = [925, 900, 875, 850, 825, 800, 775, 750, 700, 650, 600, 550, 500, 450, 400, 350] as const;
const STEP = 0.0625;
const SIDE = 25;
const LAST = 66;
const MAP_END = 62;
/** A model of one degree of the Alps, with the layers of the default model. */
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
  mapEndHour: MAP_END,
  layers: DEFAULT_PRODUCT.layers,
  capabilities: { verticalCoordinate: 'isobaric', maxVerticalLevels: ALPS_LEVELS.length, daylightFrames: 'all-hours' }
};
