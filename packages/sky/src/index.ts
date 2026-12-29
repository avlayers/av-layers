/**
 * The air over a place and its pictures: `Hour` → `read` (the air of one hour) → `readDay` (layers and events) → `paint…` (SVG text,
 * styled by sky.css). Without network and DOM.
 */
export {
  NO_DATA,
  NO_GUSTS,
  UNKNOWN,
  valleyOf,
  type Hour,
  type Level,
  type Place,
  type Risks,
  type Rough,
  type Storm,
  type Zone
} from './hour.ts';
export { climbAt, mixedUpTo, type Mixed } from './climb.ts';
export {
  airAt,
  jump,
  read,
  stormCloud,
  strongestWind,
  windAt,
  type Air,
  type Deck,
  type WindColumn
} from './read/index.ts';
export { readDay, type Day, type Feature, type Kind } from './day/index.ts';
export { paintClouds, paintDay, paintWind, paintWinds, type Frame } from './paint/day/index.ts';
export { nowGeo, paintNow, rose, type NowFrame, type NowGeo, type PartName } from './paint/now/index.ts';
export { paintField } from './paint/field.ts';
export { paintLift, type LiftColumn } from './paint/lift.ts';
export { paintColumn, type Column } from './paint/column.ts';
export { featuresAt, probe, type Found } from './probe.ts';
export { isCalm, isCeiling, isLight, isStormy, isWet, LIGHT, rises, RULES } from './rules.ts';
export { SURFACE_VISIBILITY_BANDS_M } from '@av/soaring';
export type { Wind } from './math.ts';
export { sideOf, type Fit } from './slope.ts';
export { verdictOf, type Strain } from './strain.ts';
export { BASE_ERROR, CHECKED, topicOf, WORDS, type Topic } from './words.ts';
export * as shapes from './shapes/index.ts';
export * as air from './air.ts';
