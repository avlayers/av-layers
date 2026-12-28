import { DEFAULT_PRODUCT } from './products.js';
import type { ProductDefinition } from './index.js';

// The fixture redefines its frames, so the default model's tail shard size means nothing here.
const { tailFramesPerShard: _tail, ...base } = DEFAULT_PRODUCT;

/** Explicit test/dev import only. Never added to the production product registry. */
export const OFFLINE_PRODUCT: ProductDefinition = {
  ...base,
  id: 'offline-analytic-fixture-v2',
  source: { modelFamily: 'synthetic', configurationId: 'synthetic-offline', domainId: 'synthetic-north-america' },
  label: 'SYNTHETIC offline fixture',
  attribution: 'Generated test values. Not weather data; do not use for flight decisions.',
  coverageDescription: 'Synthetic rectangular test grid; no land, terrain, or forecast claims.',
  bounds: [-130, 20, -60, 60],
  grid: { kind: 'regular-latlon', width: 8, height: 5, earthRadiusM: 6371229, lon0: -130, lat0: 60, dx: 10, dy: -10, wrapLongitude: false },
  coverageId: 'synthetic-offline-fixture', maxNativeZoom: 2,
  frameHours: [1, 2], intervalHours: 1, terrainSubdivisionFactor: 2,
  layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate', 'sfc-temp-c', 'wind-10m-u', 'wind-10m-v', 'cloud-cover-total', 'cloud-cover-low', 'visibility'],
  capabilities: { verticalCoordinate: 'isobaric', maxVerticalLevels: 3, daylightFrames: 'all-hours' },
  freshness: { maxCycleAgeHours: 24, minHorizonHours: 0 }
};
