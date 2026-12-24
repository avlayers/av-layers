/** A real region with an invented week, behind the same doors as the live forecast. For tests, screenshots and the offline demo. */
export { createSampleFeed, type SampleFeed, type SampleOptions } from './feed/index.ts';
export {
  heightsFrom,
  ORIGIN,
  pointsOf,
  REGION,
  reliefFrom,
  sampleLand,
  type SampleAssets,
  type SampleMap,
  type SampleValleys
} from './ground.ts';
export { sampleHour } from './hours.ts';
export { AIRSPACE, ROUTES } from './region.ts';
export { pressureAt } from './weather/days.ts';
export { Weather } from './weather/index.ts';
export { terrainOf } from './weather/terrain.ts';
