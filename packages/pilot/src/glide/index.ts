/** Glides: the range of a wing over terrain, the best path to a goal, and its verdict. */
export { glideCall, type GlideCall } from './call.ts';
export { arrivalVerdict, flownSteps, glidingAt, heightCheck, isLow, type Glide } from './glide.ts';
export {
  bestGlide,
  glideMap,
  isInRange,
  isPastGround,
  leavesGround,
  reachesPast,
  searchRadius,
  type GlideMap,
  type GlideStart
} from './map.ts';
export { CLEARANCE, isReached, reach, sinkOf, type Ground, type Wing } from './search.ts';
export { windFromColumns, type AreaWind } from './wind.ts';
