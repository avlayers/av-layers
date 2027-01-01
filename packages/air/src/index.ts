/** The air over a place: `Hour` → `read` (the air of one hour) → `readDay` (layers and events). Without network, DOM and design. */
export {
  NO_DATA,
  NO_GUSTS,
  topOf,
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
export { climbAt, climbIn, dryTopOf, mixedUpTo, type Mixed } from './climb.ts';
export {
  airAt,
  atTime,
  weatherOf,
  areOneCloud,
  groundAir,
  isSparseWind,
  isTower,
  jump,
  read,
  strongestWind,
  isInAir,
  windAt,
  type Air,
  type Deck,
  type Lift,
  type ThermalCloud,
  type WindColumn
} from './read/index.ts';
export { readAt } from './read/site.ts';
export { cloudsOf, featureOf, readDay, type Arrival, type Day, type Feature, type Kind } from './day/index.ts';
export { featuresAt, probe, type Found } from './probe.ts';
export { isCalm, isCeiling, isLight, isStormy, isWet, LIGHT, rises, RULES } from './rules.ts';
export type { Wind } from './math.ts';
export { sideOf, type Fit, type Side, type Slope } from './slope.ts';
export { verdictOf, type Strain } from './strain.ts';
export * as air from './air.ts';
