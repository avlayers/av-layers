/** A real region with an invented week, behind the same doors as the live forecast. For tests, screenshots and the offline demo. */
export { createSampleFeed, type SampleFeed, type SampleOptions } from './feed.ts';
export {
  heightsFrom,
  ORIGIN,
  REGION,
  reliefFrom,
  sampleLand,
  type SampleAssets,
  type SampleMap,
  type SampleValleys
} from './ground.ts';
export { sampleHour } from './hours.ts';
export { AIRSPACE, ROUTES } from './region.ts';
export { createWeather } from './weather.ts';
