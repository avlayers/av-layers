import { HOUR_MS } from '@av/contracts/time';
import { bearingDeg, distanceM, lonNear } from '@av/contracts/geometry';
import { MAX_ROUTE_M, MAX_TURNPOINTS } from '@av/contracts/route-limits';

export { bearingDeg, MAX_ROUTE_M, MAX_TURNPOINTS };
export { DEFAULT_SPEED_KMH, MAX_SPEED_KMH, MIN_SPEED_KMH } from '@av/contracts/route-limits';

/** A turnpoint; `name` and `launchAltM` (m MSL) are carried when the point is an explicitly selected launch. */
export interface Turnpoint {
  readonly lat: number;
  readonly lon: number;
  readonly name?: string;
  readonly launchAltM?: number;
}

/** Maximum horizontal distance (m) for a turnpoint to match a catalog launch as that exact launch (covers 1e-5° route encoding). */
const EXACT_LAUNCH_M = 2;

export type LaunchLookup = (at: { lat: number; lon: number }, radiusM: number) => { readonly lat: number; readonly lon: number; readonly altitude?: number } | null;

/** Catalog altitude (m MSL) only when `point` coincides with a launch within `EXACT_LAUNCH_M`. */
export function exactLaunchAltitude(point: Pick<Turnpoint, 'lat' | 'lon'>, launch?: LaunchLookup): number | undefined {
  const site = launch?.(point, EXACT_LAUNCH_M);
  if (!site || !Number.isFinite(site.altitude)) return undefined;
  return distanceM(point, site) <= EXACT_LAUNCH_M ? site.altitude : undefined;
}

export const TASK_FORMATS = ['xctsk', 'cup', 'gpx', 'kml'] as const;
export type TaskFormat = typeof TASK_FORMATS[number];

/** 1 µs spans about four ULPs at Unix epoch milliseconds. */
export const TIME_EPS_MS = 1e-3;
export const SPAN_EPS_M = 1e-6;

/** How the route speed is interpreted: still-air average (wind triangle applied) or achieved ground average. */
export type SpeedMode = 'air' | 'ground';

/** Distance from the start to each turnpoint, in metres; the last entry is the route length. */
export function cumulativeM(points: readonly Turnpoint[]): number[] {
  const out = [0];
  for (let i = 1; i < points.length; i++) out.push(out[i - 1]! + distanceM(points[i - 1]!, points[i]!));
  return out;
}


/** `points` as one unbroken line: each longitude within 180° of the one before, as a map draws across ±180°. */
export const unwrapped = <T extends { lon: number }>(points: readonly T[]): T[] => {
  let near = points[0]?.lon ?? 0;
  return points.map(point => ({ ...point, lon: near = lonNear(point.lon, near) }));
};

/** The point `atM` metres along the route and the leg it lies on (linear in degrees within a leg, as drawn). */
export function pointAlong(points: readonly Turnpoint[], cumulative: readonly number[], atM: number): { lat: number; lon: number; leg: number } {
  const last = points.length - 1;
  let leg = 0;
  while (leg < last - 1 && cumulative[leg + 1]! < atM) leg++;
  const a = points[leg]!, b = points[Math.min(leg + 1, last)]!, span = (cumulative[leg + 1] ?? 0) - cumulative[leg]!;
  const t = span > 0 ? Math.min(1, Math.max(0, (atM - cumulative[leg]!) / span)) : 0;
  return { lat: a.lat + (b.lat - a.lat) * t, lon: lonNear(a.lon + (lonNear(b.lon, a.lon) - a.lon) * t, 0), leg };
}

/** The route's line from `startM` to `endM` metres along it, turnpoints included, as unbroken `[lon, lat]`. */
export function pathBetween(points: readonly Turnpoint[], cumulative: readonly number[], startM: number, endM: number): [number, number][] {
  const inner = points.slice(1, -1).filter((_, i) => cumulative[i + 1]! > startM && cumulative[i + 1]! < endM);
  return unwrapped([pointAlong(points, cumulative, startM), ...inner, pointAlong(points, cumulative, endM)]).map(p => [p.lon, p.lat]);
}

/** One forecast sample along the route: where, and the hour it is read at. */
export interface RouteSample {
  readonly atM: number;
  readonly lat: number;
  readonly lon: number;
  readonly leg: number;
  readonly etaMs: number;
  /** The frame nearest the ETA, or null past the run's last frame. */
  readonly frame: string | null;
}

/** A forecast frame along the route timeline; `stepMs` is its scheduled cadence (defaults to one hour). */
export interface RouteFrame {
  readonly id: string;
  readonly validMs: number;
  readonly stepMs?: number;
}

/** A contiguous distance span along a route flown at `speedMps` (m/s), or null when it makes no progress. */
export interface SpeedSpan {
  readonly startM: number;
  readonly endM: number;
  readonly speedMps: number | null;
}

/** An interior turnpoint replaces even samples within this distance (m). Endpoints and earlier turnpoints take priority. */
const TURNPOINT_DEDUPE_M = 50;

/**
 * Space samples by distance and nominal flight duration, then include interior turnpoints and the middle of
 * skipped legs at least half the minimum spacing. Pick the frame nearest each arrival from `flightMs`.
 */
export function planSamples(points: readonly Turnpoint[], options: {
  readonly startMs: number; readonly speedMps: number; readonly minSpacingM: number; readonly perFrame: number;
  readonly frames: readonly RouteFrame[];
  /** Each leg's ground speed (m/s), null where the pilot makes no progress; still air at `speedMps` where absent. The sample spacing stays the still-air one. */
  readonly legSpeedMps?: readonly (number | null)[];
  /** Per-span ground speeds along the route, taking precedence over `legSpeedMps` for intermediate sample ETAs. */
  readonly speedSpans?: readonly SpeedSpan[];
  /** Stationary thermal climb-out dwell (ms) at launch (`atM = 0`) before Leg 1 cruise begins. */
  readonly launchDwellMs?: number;
}): RouteSample[] {
  const cumulative = cumulativeM(points), length = cumulative.at(-1) ?? 0;
  if (points.length < 2 || length <= 0 || !options.frames.length) return [];
  const hours = Math.max(1, Math.ceil(length / options.speedMps / 3600));
  const count = Math.max(2, Math.min(Math.floor(length / options.minSpacingM) + 1, options.perFrame * hours));
  const along = Array.from({ length: count }, (_, i) => (length * i) / (count - 1));
  // Interior turnpoints (bounded by MAX_TURNPOINTS) join the sample set so localized turnpoint hazards are never straddled.
  const turnpoints: number[] = [];
  for (const atM of cumulative.slice(1, Math.min(cumulative.length - 1, MAX_TURNPOINTS - 1))) {
    if (atM > TURNPOINT_DEDUPE_M && length - atM > TURNPOINT_DEDUPE_M && !turnpoints.some(m => Math.abs(m - atM) <= TURNPOINT_DEDUPE_M)) {
      turnpoints.push(atM);
    }
  }
  const even = along.filter((atM, i) => i === 0 || i === count - 1 || !turnpoints.some(tp => Math.abs(tp - atM) <= TURNPOINT_DEDUPE_M));
  // A leg the even spacing steps over (a coarse grid's triangle) is read at its middle.
  const middles = cumulative.slice(1).flatMap((end, leg) => {
    const begin = cumulative[leg]!;
    return end - begin >= options.minSpacingM / 2 && !along.some(atM => atM > begin && atM < end) ? [(begin + end) / 2] : [];
  });
  return [...even, ...turnpoints, ...middles].sort((a, b) => a - b).map(atM => {
    const etaMs = options.startMs + flightMs(cumulative, atM, options.speedMps, options.legSpeedMps, options.speedSpans, options.launchDwellMs);
    return sampleAt(points, cumulative, atM, etaMs, nearestFrame(options.frames, etaMs));
  });
}

/** The sample `atM` along the route, read at `frame`: four decimals (about 11 m) keep request URLs identical between edits that leave a point in place. */
function sampleAt(points: readonly Turnpoint[], cumulative: readonly number[], atM: number, etaMs: number, frame: string | null): RouteSample {
  const at = pointAlong(points, cumulative, atM);
  return { atM, lat: Math.round(at.lat * 1e4) / 1e4, lon: Math.round(at.lon * 1e4) / 1e4, leg: at.leg, etaMs, frame };
}

/**
 * Time (ms) to fly `atM` along a route: across `speedSpans` when given, else legs ending at `cumulative`, each at its
 * `legSpeedMps` or `speedMps`; Infinity once `atM` lies past the start of a span or leg with no progress (a null speed).
 */
export function flightMs(
  cumulative: readonly number[],
  atM: number,
  speedMps: number,
  legSpeedMps?: readonly (number | null)[],
  speedSpans?: readonly SpeedSpan[],
  launchDwellMs = 0
): number {
  if (atM <= 0) return 0;
  const dwell = launchDwellMs > 0 ? launchDwellMs : 0;
  if (speedSpans?.length) {
    let ms = dwell, covered = 0;
    for (const span of speedSpans) {
      if (span.startM >= atM) break;
      if (span.startM > covered) ms += (Math.min(atM, span.startM) - covered) / speedMps * 1000;
      if (span.speedMps === null) return Infinity;
      const end = Math.min(atM, span.endM);
      if (end > span.startM) ms += (end - span.startM) / span.speedMps * 1000;
      covered = Math.max(covered, end);
    }
    if (atM > covered) ms += (atM - covered) / speedMps * 1000;
    return ms;
  }
  if (!legSpeedMps) return dwell + atM / speedMps * 1000;
  let ms = dwell;
  for (let leg = 0; leg + 1 < cumulative.length && cumulative[leg]! < atM; leg++) {
    const speed = legSpeedMps[leg] === undefined ? speedMps : legSpeedMps[leg];
    if (speed === null) return Infinity;
    ms += (Math.min(atM, cumulative[leg + 1]!) - cumulative[leg]!) / speed * 1000;
  }
  return ms;
}

/** The time (ms) a pilot reaches `atM` along the route, between the samples' ETAs; null past a leg with no progress. */
export function etaAt(
  samples: readonly RouteSample[],
  atM: number,
  speedSpans?: readonly SpeedSpan[],
  startMs?: number,
  blockedAtM?: number | null,
  launchDwellMs = 0
): number | null {
  if (speedSpans?.length && startMs !== undefined) {
    if (atM < 0 || (blockedAtM != null && atM >= blockedAtM)) return null;
    if (atM === 0) return startMs;
    let ms = startMs + (launchDwellMs > 0 ? launchDwellMs : 0);
    for (const span of speedSpans) {
      if (span.speedMps === null) return null;
      if (atM <= span.endM) return ms + Math.max(0, atM - span.startM) / span.speedMps * 1000;
      ms += (span.endM - span.startM) / span.speedMps * 1000;
    }
    return null;
  }
  if (!samples.length) return null;
  if (atM <= 0) return Number.isFinite(samples[0]!.etaMs) ? samples[0]!.etaMs : null;
  let i = 0;
  while (i < samples.length - 1 && samples[i + 1]!.atM < atM) i++;
  const a = samples[i]!, b = samples[Math.min(i + 1, samples.length - 1)]!;
  const aEta = i === 0 && launchDwellMs > 0 ? a.etaMs + launchDwellMs : a.etaMs;
  const t = b.atM > a.atM ? Math.max(0, Math.min(1, (atM - a.atM) / (b.atM - a.atM))) : 0;
  const ms = t === 0 ? aEta : aEta + (b.etaMs - aEta) * t;
  return Number.isFinite(ms) ? ms : null;
}

/** Where along the route (m) the pilot is at `ms`, or null outside the flight (or past where it stops progressing). */
export function distanceAt(
  samples: readonly RouteSample[],
  ms: number,
  speedSpans?: readonly SpeedSpan[],
  startMs?: number,
  launchDwellMs = 0
): number | null {
  const dwell = launchDwellMs > 0 ? launchDwellMs : 0;
  if (speedSpans?.length && startMs !== undefined) {
    if (ms < startMs) return null;
    if (ms <= startMs + dwell) return 0;
    let t = startMs + dwell;
    for (const span of speedSpans) {
      if (span.speedMps === null || !(span.speedMps > 0)) return null;
      const endMs = t + (span.endM - span.startM) / span.speedMps * 1000;
      if (ms <= endMs) return span.startM + (ms - t) / 1000 * span.speedMps;
      t = endMs;
    }
    return null;
  }
  const first = samples[0], last = samples.findLast(sample => Number.isFinite(sample.etaMs));
  if (!first || !last || ms < first.etaMs || ms > last.etaMs) return null;
  if (ms <= first.etaMs + dwell) return 0;
  let i = 0;
  while (i < samples.length - 1 && samples[i + 1]!.etaMs < ms) i++;
  const a = samples[i]!, b = samples[Math.min(i + 1, samples.length - 1)]!;
  const aEta = i === 0 ? a.etaMs + dwell : a.etaMs;
  const t = b.etaMs > aEta ? (ms - aEta) / (b.etaMs - aEta) : 0;
  return a.atM + (b.atM - a.atM) * t;
}

/** What a profile is read for: the route, start time, cruise speed (m/s), speed mode, optional leg schedule and build. */
interface RouteRequest {
  readonly points: readonly Turnpoint[];
  readonly startMs: number;
  readonly speedMps: number;
  readonly speedMode?: SpeedMode;
  readonly scheduledLegSpeedsMps?: readonly number[];
  readonly launchDwellMs?: number;
  readonly buildId: string;
}

const sameSchedule = (a?: readonly number[], b?: readonly number[]): boolean =>
  a === b || (!!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]));

/** Whether a read for `read` answers `shown`: until it does, the planner's head fades. */
export const answers = (read: RouteRequest, shown: RouteRequest): boolean =>
  read.points === shown.points && read.startMs === shown.startMs && read.speedMps === shown.speedMps
  && (read.speedMode ?? 'air') === (shown.speedMode ?? 'air')
  && sameSchedule(read.scheduledLegSpeedsMps, shown.scheduledLegSpeedsMps)
  && (read.launchDwellMs ?? 0) === (shown.launchDwellMs ?? 0)
  && read.buildId === shown.buildId;


/** One forecast frame's contiguous support interval `[startMs, endMs]` under `nearestFrame`. */
export interface FrameInterval {
  readonly startMs: number;
  readonly endMs: number;
  readonly id: string;
}

/** Contiguous support intervals of `nearestFrame(frames, ms)`, in chronological order. */
export function frameIntervals(frames: readonly RouteFrame[]): FrameInterval[] {
  const out: FrameInterval[] = [];
  for (let i = 0; i < frames.length; i++) {
    const cur = frames[i]!, prev = frames[i - 1], next = frames[i + 1];
    const own = Math.max(HOUR_MS, cur.stepMs ?? HOUR_MS);
    const after = Math.max(HOUR_MS, next?.stepMs ?? HOUR_MS);
    const upperStep = next && after > own && next.validMs - cur.validMs <= after ? after : own;
    const prevMid = prev ? (prev.validMs + cur.validMs) / 2 : -Infinity;
    const nextMid = next ? (cur.validMs + next.validMs) / 2 : Infinity;
    const startMs = Math.max(cur.validMs - own / 2, prevMid);
    const endMs = Math.min(cur.validMs + upperStep / 2, nextMid);
    if (startMs <= endMs) out.push({ startMs, endMs, id: cur.id });
  }
  return out;
}

/**
 * The frame within half its scheduled step of `ms` (±30 min for hourly frames, ±90 min for scheduled 3-hourly frames);
 * missing-frame gaps and times outside that support stay unknown.
 */
export function nearestFrame(frames: readonly RouteFrame[], ms: number): string | null {
  if (!frames.length || !Number.isFinite(ms)) return null;
  let bestIndex = 0;
  for (let i = 1; i < frames.length; i++) if (Math.abs(frames[i]!.validMs - ms) < Math.abs(frames[bestIndex]!.validMs - ms)) bestIndex = i;
  const best = frames[bestIndex]!, next = frames[bestIndex + 1];
  const own = Math.max(HOUR_MS, best.stepMs ?? HOUR_MS), after = Math.max(HOUR_MS, next?.stepMs ?? HOUR_MS);
  const step = ms > best.validMs && next && after > own && next.validMs - best.validMs <= after ? after : own;
  return Math.abs(best.validMs - ms) <= step / 2 ? best.id : null;
}

/** The component of a wind (blowing from `fromDeg`) along a course: positive is a tailwind. */
export function alongTrackMps(speedMps: number, fromDeg: number, courseDeg: number): number {
  return -speedMps * Math.cos(((fromDeg - courseDeg) * Math.PI) / 180);
}

// Google's encoded polyline (latitude then longitude, 1e5), as route links carry it.
function encodeSigned(value: number): string {
  let v = value < 0 ? ~(value << 1) : value << 1, out = '';
  while (v >= 0x20) { out += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
  return out + String.fromCharCode(v + 63);
}

/** Encodes `values` as signed deltas per column of `stride` at `factor`. */
function encodePolyline(values: readonly number[], stride: number, factor = 1e5): string {
  const last = new Array<number>(stride).fill(0);
  let out = '';
  values.forEach((value, i) => {
    const scaled = Math.round(value * factor), column = i % stride;
    out += encodeSigned(scaled - last[column]!);
    last[column] = scaled;
  });
  return out;
}

/** Signed integers of a polyline without deltas, as XCTrack's QR turnpoints use them. */
export function encodeIntegers(values: readonly number[]): string {
  return values.map(value => encodeSigned(Math.round(value))).join('');
}

export function encodeRoute(points: readonly Turnpoint[]): string {
  return encodePolyline(points.flatMap(point => [point.lat, point.lon]), 2);
}

/** The turnpoints of a `route=` value, or null when it is malformed, has fewer than two or more than 30 points, or runs past 500 km. */
export function decodeRoute(encoded: string): Turnpoint[] | null {
  const numbers: number[] = [];
  let current = 0, shift = 0;
  for (let i = 0; i < encoded.length; i++) {
    const b = encoded.charCodeAt(i) - 63;
    if (b < 0 || b > 63) return null;
    current |= (b & 0x1f) << shift;
    if (b < 0x20) { numbers.push(current & 1 ? ~(current >> 1) : current >> 1); current = 0; shift = 0; } else if ((shift += 5) > 30) return null;
  }
  if (shift !== 0 || numbers.length % 2 || numbers.length < 4 || numbers.length > MAX_TURNPOINTS * 2) return null;
  const points: Turnpoint[] = [];
  let lat = 0, lon = 0;
  for (let i = 0; i < numbers.length; i += 2) {
    lat += numbers[i]!; lon += numbers[i + 1]!;
    if (Math.abs(lat) > 90e5 || Math.abs(lon) > 180e5) return null;
    points.push({ lat: lat / 1e5, lon: lon / 1e5 });
  }
  return (cumulativeM(points).at(-1) ?? 0) <= MAX_ROUTE_M ? points : null;
}

/** Douglas–Peucker on screen points: keeps the corners of a drawn stroke within `tolerance` pixels. */
export function simplify(points: readonly (readonly [number, number])[], tolerance: number): (readonly [number, number])[] {
  if (points.length < 3) return [...points];
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop()!;
    const [ax, ay] = points[first]!, [bx, by] = points[last]!, dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
    let worst = -1, worstAt = 0;
    for (let i = first + 1; i < last; i++) {
      const [px, py] = points[i]!;
      // Distance to the segment, so a stroke that doubles back (an out-and-return) keeps its far end.
      const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (len * len)));
      const d = Math.hypot(px - ax - t * dx, py - ay - t * dy);
      if (d > worst) { worst = d; worstAt = i; }
    }
    if (worst > tolerance) { keep[worstAt] = 1; stack.push([first, worstAt], [worstAt, last]); }
  }
  return points.filter((_, i) => keep[i]);
}
