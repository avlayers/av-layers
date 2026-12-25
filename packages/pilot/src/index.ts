/** Everything a pilot decides with, as pure functions: no fetch, no DOM, SI units in and out. */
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
  WORLD,
  xy,
  type Box,
  type LatLon,
  type Pos
} from './geo.ts';
export { binds, isClosed, isUnder, meetsGround, roomOver, type AirZone, type Bound } from './airspace.ts';
export { gridRelief, type Relief } from './relief.ts';
export { groundCut } from './cut.ts';
export { homeOf } from './homes.ts';
export { formatter, IMPERIAL, METRIC, signed, type Format, type Units } from './units.ts';
export { kmh, PILOT_IDS, PILOTS, toKmh, WING_IDS, WINGS, type Limits, type PilotId, type WingId } from './limits.ts';
export { closedDeck, facts, isDark, isLifting, windOver, type Blow, type Facts, type Fit, type Spot } from './facts.ts';
export { bareSpot, isBare } from './bare.ts';
export { spotOn, spotReach, type Listed } from './spot.ts';
export {
  call,
  isFlyable,
  landingVerdict,
  longest,
  MOST,
  NO_CALL,
  RANK,
  REASONS,
  inWords,
  sayCall,
  sayWhy,
  VERDICTS,
  WAITING,
  warns,
  windVerdict,
  type Call,
  type Check,
  type CheckId,
  type Reason,
  type Verdict
} from './call/index.ts';
export { fly, loss, pathTo, reach, type Ground, type Wing, type WindAt } from './glide.ts';
export { glideAgain, glideCall, glideMap, glideTo, margin, zoneOnWay, type Glide, type GlideMap } from './gliding.ts';
export { sunlight } from './sunlight.ts';
export { freshness, runsAt, witness, type Observation, type Station, type StationKind } from './live.ts';
export { flyRoute, ROUTE_REASONS, type Flight, type RouteAir } from './route/index.ts';
export { apart, isSendable, straightened } from './line.ts';
export { decodeLine, encodeLine, encodePoints } from './polyline.ts';
export { TASK_FORMATS, taskFile, waypoints, xctrackCode, xctrackLink, type Waypoint } from './tasks.ts';
