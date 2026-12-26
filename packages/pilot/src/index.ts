/** Decisions of a pilot as pure functions, in SI units: calls, glides, routes, airspace and limits. */
export {
  bearing,
  boxAround,
  boxOf,
  distance,
  inRing,
  latLon,
  lengthOf,
  metresPerUnit,
  pointName,
  squareAround,
  step,
  validPosition,
  WORLD,
  xy,
  type Box,
  type LatLon,
  type Pos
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
export { areasOf } from './zoneparts.ts';
export { gridRelief, type Relief } from './relief.ts';
export { groundCut } from './cut.ts';
export { homeOf } from './homes.ts';
export { fillQuantities } from './quantities.ts';
export { compact, formatter, IMPERIAL, METRIC, signed, UNITS, type Format, type Units } from './units.ts';
export {
  GLIDE_RANGES,
  isWithin,
  kmh,
  LIMIT_IDS,
  LIMIT_RANGES,
  PILOT_IDS,
  pilotOf,
  PILOTS,
  ROUTE_SPEEDS,
  strictest,
  toKmh,
  WING_IDS,
  WING_RANGES,
  WINGS,
  type LimitId,
  type Limits,
  type PilotId,
  type ValueRange,
  type WingId
} from './limits.ts';
export {
  airOver,
  closedDeck,
  facts,
  isDark,
  isLifting,
  windOnLanding,
  windOver,
  type Facts,
  type Spot
} from './facts.ts';
export { bareSpot, isBare, placeId } from './bare.ts';
export { spotOn, spotReach, type Listed } from './spot.ts';
export {
  ALOFT,
  airCall,
  call,
  checkOf,
  isFlyable,
  landingVerdict,
  launchBounds,
  longest,
  spansOf,
  HARD_LIMITS,
  NO_CALL,
  rainCall,
  RANK,
  reachCheck,
  REASONS,
  verdictText,
  callText,
  reasonText,
  settle,
  SIGHT,
  strainOver,
  takeoff,
  unsure,
  VERDICTS,
  WAITING,
  isWarning,
  windVerdict,
  type Call,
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
  heightCheck,
  isReached,
  reach,
  windFromColumns,
  type AreaWind,
  type Glide,
  type GlideMap,
  type GlideStart,
  type Ground,
  type Wing
} from './glide/index.ts';
export { sunlight } from './sunlight.ts';
export {
  closeness,
  freshness,
  heightApart,
  medianDifference,
  type Observation,
  type Station,
  type StationKind
} from './live.ts';
export type { Country } from './country.ts';
export { flyRoute, isHeadwind, LOW, meanHeight, type Flight, type Way } from './route/index.ts';
export { MAX_LENGTH_M, MAX_POINTS, withoutRepeats, isSendable, simplified, stopsOn } from './line.ts';
export { decodeLine, encodeLine, encodePoints } from './polyline.ts';
export { TASK_FORMATS, taskFile, waypoints, xctrackCode, xctrackLink, type Waypoint } from './tasks.ts';
