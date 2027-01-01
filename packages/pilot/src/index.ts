/**
 * Decisions of a pilot as pure functions: calls, glides, routes, airspace and limits. Values are in SI units, moments in ms, the time of a
 * glide in minutes, and that of a route in hours of the day.
 */
export {
  bearing,
  between,
  boxAround,
  boxOf,
  COMPASS,
  distance,
  inRing,
  latLon,
  lengthOf,
  isInBox,
  metresPerUnit,
  nearestOn,
  pointName,
  scaleOf,
  squareAround,
  step,
  validPosition,
  WORLD,
  UNITS_PER_DEGREE,
  xNear,
  xy,
  zoomOf,
  type Box,
  type LatLon,
  type Pos,
  type View
} from './geo.ts';
export {
  isRestrictive,
  isUnder,
  limitsOver,
  meetsGround,
  zoneOnGround,
  zoneOver,
  type AirZone,
  type Bound,
  type Heights
} from './airspace.ts';
export { GROUND_AROUND, GROUND_CELL, gridRelief, type Relief } from './relief.ts';
export { groundCut } from './cut.ts';
export { fillQuantities, quantity } from './quantities.ts';
export { compact, formatter, IMPERIAL, METRIC, MILE, signed, UNITS, type Format, type Units } from './units.ts';
export {
  DEFAULT_LIMITS,
  DEFAULT_ROUTE_SPEED,
  DEFAULT_WING,
  GLIDE_HEIGHTS_M,
  GLIDE_RANGES,
  isWithin,
  kmh,
  LIMIT_COLOURS,
  LIMIT_IDS,
  LIMIT_RANGES,
  ROUTE_SPEEDS,
  strictest,
  toKmh,
  WING_RANGES,
  type LimitId,
  type Limits,
  type ValueRange
} from './limits.ts';
export { daylightInBox } from './daylight-box.ts';
export { airOver, facts, isDark, isLifting, standAt, type Facts, type Light, type Spot } from './facts.ts';
export { bareSpot, isBare, isOnlyNamed, placeId } from './bare.ts';
export { isTowField, spotOn, spotReach, type Listed } from './spot.ts';
export {
  ALOFT,
  FAR_OVER,
  airCall,
  aloftBounds,
  call,
  checkOf,
  isGrounded,
  launchBounds,
  longest,
  spansOf,
  HARD_LIMITS,
  NO_CALL,
  NO_SIGNAL,
  rainCall,
  RANK,
  reachCheck,
  nameOf,
  OFF_SECTOR,
  REASONS,
  verdictText,
  callText,
  settle,
  SIGHT,
  strainAloft,
  strainIn,
  openCall,
  BEYOND,
  VERDICTS,
  WAITING,
  wayReason,
  directionCheck,
  isWarning,
  windVerdict,
  type Call,
  type Check,
  type CheckId,
  type Reason,
  type Settled,
  type Span,
  type Verdict
} from './call/index.ts';
export {
  arrivalVerdict,
  bestGlide,
  CLEARANCE,
  flownSteps,
  glideCall,
  glideMap,
  glidingAt,
  heightCheck,
  isInRange,
  isLow,
  isPastGround,
  leavesGround,
  isReached,
  reach,
  reachesPast,
  searchRadius,
  sinkOf,
  windFromColumns,
  type AreaWind,
  type Glide,
  type GlideCall,
  type GlideMap,
  type GlideStart,
  type Ground,
  type Wing
} from './glide/index.ts';
export type { Country } from './country.ts';
export {
  flyRoute,
  isHeadwind,
  isRoughAt,
  LOW,
  meanHeight,
  passingAt,
  SAME,
  type Flight,
  type RoutePart,
  type Way
} from './route/index.ts';
export { MAX_LENGTH_M, MAX_POINTS, routeLine, withoutRepeats, isSendable } from './line.ts';
export { metresTo, placeOn, stopsOn } from './positions.ts';
export { lineInBox, simplified } from './drawing.ts';
export { decodeLine, encodeLine, encodePoints } from './polyline.ts';
