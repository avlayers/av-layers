export {
  blank,
  hasFailed,
  known,
  lackOf,
  LOADING,
  mapReading,
  missing,
  ready,
  unserved,
  valueOf,
  whole,
  worstLack,
  type Reading
} from './reading.ts';
export { BESIDE, covers, reaches, type Areas, type Extent, type SavedArea } from './areas.ts';
export { GAPS } from './gaps.ts';
export { clockAt, dayName, type Clock } from './clock.ts';
export { hasMissingParts, loadWithRetry } from './retry.ts';
export { HEIGHT_TILES } from './terrain.ts';
export { waitingFeed } from './waiting.ts';
export { bordersOf, choiceKey, DAYS, daysOf, RIDGE, SURFACE_M, windHeight } from './feed.ts';
export type {
  AirColumn,
  Airspace,
  Along,
  Choice,
  Feed,
  Field,
  FieldId,
  Found,
  LaunchWeek,
  LineId,
  Lines,
  Run,
  Standing,
  Week,
  WindField,
  WindHeight
} from './feed.ts';
