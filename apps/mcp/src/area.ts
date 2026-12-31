import { HOUR_MS as HOUR } from '@av/contracts/time';
import { OCTANT_DEG, OCTANTS, WEATHER_DISPLAY } from '@av/contracts/weather';
import { localMs, mosaicTexelAt, nextDay, siteDay, type FieldMosaic, type PinnedBuild } from '@av/client';
import { convergenceLines, extentM, LINE_MIN_CELLS, LINE_MIN_EXTENT_M, lineValue } from '@av/client/convergence-lines';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { bearingDeg, destinationPoint, distanceM, gridSpacingM, lonNear, METRES_PER_DEGREE, normalizeLon, prepareGridGeometry, type GeographicBounds, type Grid, type GridGeometry } from '@av/contracts/geometry';
import { CONVERGENCE_LINE_LEVELS, CONVERGENCE_LINE_MAX_SPACING_M, convergenceScale, STATUS_MASK, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_VALID } from '@av/contracts/layers';
import { LIGHTNING_MODELS } from '@av/contracts/model-options';
import { renderedFrames, type ModelId } from '@av/contracts/publication';
import { STAR_RATING_PARAMETERS } from '@av/soaring';
import { boltLevel } from '@av/contracts/wind-data';
import { COMPASS } from '@av/pilot';
import { boxCells, readFields, type FieldMissing, type FieldRead } from './fields.ts';
import { autoPicker, basis, covers, opening, pinnedBuild, today, type Options, type Place } from './runs.ts';
import { consecutive, localTime } from './hours.ts';
import type { LaunchClient } from './upstream.ts';

const DEFAULT_PARTS = ['storms', 'rain', 'convergence'] as const;
export const AREA_PARTS = [...DEFAULT_PARTS, 'lift'] as const;
type AreaPart = (typeof AREA_PARTS)[number];

interface AreaRequest extends Place {
  readonly radius_km?: number;
  readonly date?: string;
  readonly include_night?: boolean;
  readonly model?: ModelId | 'auto';
  readonly run?: string;
  readonly detail?: 'summary' | 'hours';
  readonly parts?: readonly AreaPart[];
}

/** Requests one call may make, retries included, and how long it may read before answering with what arrived. */
const AREA_REQUESTS = 40, AREA_MS = 20_000;
/** Padded box sides, in cells: rain and lift at the finest level that fits 60 (≤ 2×2 tiles), Convergence lines on native cells within 120 (≤ 3×3). */
const AREA_CELLS = 60, LINE_CELLS = 120;
/** Calls working at once per isolate, each holding up to about 4 MB; area calls wait up to `AREA_WAIT_MS` for a self-expiring lease. */
const AREA_CALLS = 4, AREA_WAIT_MS = 2_000, AREA_LEASE_MS = AREA_MS + 1_000, AREA_POLL_MS = 25;
// #1574. A negative line result requires coverage of half the circle. Flag partial reads separately.
const LINE_COVERAGE = { minimum: 0.5, partialBelow: 0.8 } as const;
const LINE_CLOSURE_M = 1000, LINE_EDGE_CELLS = 1.5, HERE_KM = 2.5;
/** A ridge whose outline closes inside the box is a line once it runs about this many times longer than it is wide, else a patch. */
const LINE_MIN_ASPECT = 3;
const RINGS_KM = [10, 25, 50, 100];
/** Rain shares count cells at ≥ 0.1 mm/h (drawn) and ≥ 1 mm/h (the star rule's wet hours). */
const WET_MMH = WEATHER_DISPLAY.rainMinMmH, HEAVY_MMH = STAR_RATING_PARAMETERS.rainHazardMmPerHour;
const AXES = ['N-S', 'NE-SW', 'E-W', 'SE-NW'] as const;
const LEVELS = ['none', 'dry_lightning', 'thunderstorm', 'thunderstorm_lightning_modelled'] as const;
const LEVELS_MEANING = { dry_lightning: 'model lightning with CAPE nearby and little rain: gusts with no shower to see', thunderstorm: 'rain with CAPE nearby',
  thunderstorm_lightning_modelled: 'a thunderstorm with model lightning nearby' } as const;
const SCORED = new Set(['gfs', 'rrfs']);

export class AreaBusyError extends Error { constructor() { super('Too many map reads at once. Try again in a few seconds'); } }

// Self-expiring per-request leases and waiters ensure cancelled Worker IoContexts release capacity even when `finally` skips.
const leases = new Map<symbol, number>();
interface Waiter { readonly expiresAt: number; readonly need: number; bypassed: boolean }
const waiters = new Map<symbol, Waiter>();

function pruneSlots(nowMs: number): void {
  for (const [token, expiresAt] of leases) if (expiresAt <= nowMs) leases.delete(token);
  for (const [token, waiter] of waiters) if (waiter.expiresAt <= nowMs) waiters.delete(token);
}

function pollWait(signal: AbortSignal, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => { signal.removeEventListener('abort', aborted); resolve(); };
    const aborted = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', aborted, { once: true });
  });
}

interface SlotOptions {
  /** Leases to hold, from 1 to `AREA_CALLS` (default 1). */
  readonly leases?: number;
  /** How long to wait in FIFO order for capacity (default `AREA_WAIT_MS`). */
  readonly waitMs?: number;
}

/** Holds `leases` of `AREA_CALLS` self-expiring leases for `work`, waiting in FIFO order up to `waitMs` (or until `signal` aborts). */
export async function slot<T>(signal: AbortSignal, work: () => Promise<T>, { leases: need = 1, waitMs = AREA_WAIT_MS }: SlotOptions = {}): Promise<T> {
  if (!Number.isInteger(need) || need < 1 || need > AREA_CALLS) throw new RangeError('Invalid slot lease count');
  signal.throwIfAborted();
  const startMs = Date.now(), deadline = startMs + waitMs;
  let nowMs = startMs, waited = 0;
  const ticket = Symbol(), entry: Waiter = { expiresAt: deadline, need, bypassed: false };
  const leave = () => { waiters.delete(ticket); };
  const tryAcquire = (): boolean => {
    if (leases.size + need > AREA_CALLS) return false;
    const head = waiters.values().next().value;
    if (!head || head === entry) return true;
    // Allow at most one smaller caller to use an idle lease while a larger waiter cannot yet fit, preventing starvation.
    if (!head.bypassed && leases.size + head.need > AREA_CALLS) {
      head.bypassed = true;
      return true;
    }
    return false;
  };
  pruneSlots(nowMs);
  if (!tryAcquire()) {
    waiters.set(ticket, entry);
    signal.addEventListener('abort', leave, { once: true });
    try {
      while (!tryAcquire()) {
        const remaining = Math.min(deadline - nowMs, waitMs - waited);
        if (remaining <= 0) throw new AreaBusyError();
        const step = Math.min(AREA_POLL_MS, remaining);
        await pollWait(signal, step);
        signal.throwIfAborted();
        waited += step;
        nowMs = Math.max(Date.now(), startMs + waited);
        pruneSlots(nowMs);
      }
    } finally {
      signal.removeEventListener('abort', leave);
      leave();
    }
  }
  const tokens = Array.from({ length: need }, () => Symbol());
  for (const token of tokens) leases.set(token, nowMs + AREA_LEASE_MS);
  const release = () => { for (const token of tokens) leases.delete(token); };
  signal.addEventListener('abort', release, { once: true });
  try { return await work(); } finally { signal.removeEventListener('abort', release); release(); }
}

const RAD = Math.PI / 180;
const sector = (deg: number) => Math.floor((deg + OCTANT_DEG / 2) / OCTANT_DEG) % OCTANTS;
const floorTo = (km: number, step: number) => Math.floor(km / step) * step;
/** `count` of `of` to 2 decimals, never rounded to 0 or to 1 when it is neither. */
const share = (count: number, of: number) => !count ? 0 : count >= of ? 1 : Math.min(0.99, Math.max(0.01, Math.round(count / of * 100) / 100));

/** The lon/lat box around the circle, clamped at the poles and full longitude when it reaches a pole or spans 360°. @internal */
export function circleBox(place: Place, km: number): GeographicBounds {
  const dLat = km * 1000 / METRES_PER_DEGREE;
  const south = Math.max(-90, place.lat - dLat), north = Math.min(90, place.lat + dLat);
  if (south <= -90 || north >= 90) return [-180, south, 180, north];
  const dLon = dLat / Math.cos(Math.max(Math.abs(south), Math.abs(north)) * RAD);
  if (dLon >= 180) return [-180, south, 180, north];
  return [normalizeLon(place.lon - dLon), south, normalizeLon(place.lon + dLon), north];
}

/**
 * The circle as an even lattice of points half a read cell's short side apart, each with its distance (km), the distance to the
 * nearest point of its cell (`edge`: the cell centre's distance less half the cell diagonal), its sector and the read texel under it:
 * -1 outside the model (off the grid, or in a tile the model does not store). Shares are shares of these points.
 */
function lattice(read: FieldRead, grid: Grid, geometry: GridGeometry, place: Place, radiusKm: number, sides: { x: number; y: number }) {
  // Spacing at most a third of the radius (so coarse grids populate every sector) and at least radius / 120 (bounding polar memory).
  const spacing = Math.max(radiusKm / 120, Math.min(Math.min(sides.x, sides.y) * read.stride / 2, radiusKm / 3));
  const halfDiagonal = Math.hypot(sides.x, sides.y) * read.stride / 2, steps = Math.min(120, Math.floor(radiusKm / spacing));
  const size = (2 * steps + 1) ** 2, km = new Float32Array(size), edge = new Float32Array(size), sectors = new Uint8Array(size), texels = new Int32Array(size);
  const { box } = read, centres = new Map<number, number>();
  const centreKm = (texel: number) => {
    let known = centres.get(texel);
    if (known === undefined) {
      const x = (box.originX + texel % box.width) * box.stride + (box.stride - 1) / 2, y = (box.originY + Math.floor(texel / box.width)) * box.stride + (box.stride - 1) / 2;
      const point = geometry.gridToGeographic(x, y);
      centres.set(texel, known = point ? distanceM(place, point) / 1000 : Infinity);
    }
    return known;
  };
  let count = 0;
  for (let u = -steps; u <= steps; u++) for (let v = -steps; v <= steps; v++) {
    const r = Math.hypot(u, v) * spacing;
    if (r > radiusKm) continue;
    const deg = (Math.atan2(u, v) / RAD + 360) % 360, point = destinationPoint(place, deg, r * 1000), found = mosaicTexelAt(box, grid, geometry, point.lat, point.lon);
    const texel = found >= 0 && read.covered[found] ? found : -1;
    km[count] = r; edge[count] = texel >= 0 ? Math.max(0, Math.min(r, centreKm(texel) - halfDiagonal)) : r; sectors[count] = sector(deg); texels[count] = texel;
    count++;
  }
  return { radiusKm, km, edge, sectors, texels, count };
}
type Lattice = ReturnType<typeof lattice>;

/** Points in a coarse cell can share its edge distance. Take the nearest sample for the bearing. */
const closer = ({ edge, km }: Lattice, p: number, best: number) =>
  best < 0 || edge[p]! < edge[best]! || (edge[p] === edge[best] && km[p]! < km[best]!);
const directionOf = ({ km, sectors }: Lattice, p: number) => km[p]! < HERE_KM ? 'here' : COMPASS[sectors[p]!]!;

/** Hours as `HH:MM-HH:MM` spans of consecutive steps of the day (a lone hour as `HH:MM`). */
const spans = (hours: ReadonlyArray<{ index: number; label: string }>) =>
  consecutive(hours, (before, hour) => hour.index === before.index + 1).map(run => run.length === 1 ? run[0]!.label : `${run[0]!.label}-${run.at(-1)!.label}`);

/** One step of the day: a frame (`id`), or a step outside the run (`id` empty); `index` counts the day's steps. */
interface Hour { readonly id: string; readonly index: number; readonly ms: number; readonly label: string; readonly past: boolean; readonly daylight: boolean }
/** The hours ahead, whether hours ahead fall outside the run (`holes`: `early` before it starts, `late` after it ends; `lineGaps`: the daylight ones), and the answer's depth. */
interface Day { readonly ahead: readonly Hour[]; readonly holes: boolean; readonly early: boolean; readonly late: boolean; readonly lineGaps: readonly Hour[]; readonly detail: boolean }

/** The `area` tool: storm bolts, rain, Convergence lines and lift within a radius of a place on one local day, from the map's own fields. */
export async function areaForecast(api: LaunchClient, request: AreaRequest, options: Options) {
  const place = { lat: request.lat, lon: request.lon }, now = options.now(), radiusKm = request.radius_km ?? 50;
  const zone = resolveSiteTimeZone(place.lat, place.lon), timeZone = zone.timeZone, localToday = today(now, timeZone), date = request.date ?? localToday;
  const parts = new Set<AreaPart>(request.parts ?? DEFAULT_PARTS);
  const head = { ...opening(now, place, zone, localToday), date, radius_km: radiusKm };
  if (date < localToday) return { ...head, kind: 'past' as const, reason: 'map fields are not kept for past days' };
  const asked = request.model && request.model !== 'auto' ? request.model : null;
  if (asked && !covers(asked, place)) return { ...head, kind: 'not_covered' as const };
  const build: PinnedBuild | null = asked
    ? await pinnedBuild(api, asked, request.run, options.signal)
    : await autoPicker(api, place, options.signal, options.now)(date, timeZone);
  if (!build) return { ...head, kind: 'not_mapped' as const, reason: 'no model maps this day here' };

  // The hours: sunrise − 1 h to sunset + 1 h, or on to the next sunrise; 06:00-21:00 where the sun does not rise or set.
  const light = siteDay(date, timeZone, place), after = siteDay(nextDay(date), timeZone, place);
  const from = light.sun ? light.sun.sunrise - HOUR : localMs(date, 6 * 60, timeZone);
  const to = request.include_night ? (after.sun?.sunrise ?? localMs(nextDay(date), 6 * 60, timeZone)) : light.sun ? light.sun.sunset + HOUR : localMs(date, 21 * 60, timeZone);
  const mapped = renderedFrames(build.manifest), label = (ms: number) => localTime(ms, timeZone) ?? new Date(ms).toISOString().slice(11, 16);
  const step = (id: string, ms: number) => ({ id, ms, label: label(ms), past: ms <= now, daylight: light.daylight(ms) || after.daylight(ms) });
  const times = mapped.map(frame => Date.parse(frame.validTime));
  // The frames in the day, and the next one when its step (over an hour) holds the day's last minutes.
  const last = times.findLastIndex(ms => ms <= to), tail = last >= 0 && last + 1 < times.length && times[last]! < to && times[last + 1]! - times[last]! > HOUR ? last + 1 : last;
  const frames = mapped.slice(0, tail + 1).map((frame, i) => step(frame.id, times[i]!)).filter(hour => hour.ms >= from);
  const firstMs = times[0]!, lastMapped = mapped.at(-1)?.validTime;
  if (!frames.length || frames[0]!.ms > to) return { ...head, kind: 'not_mapped' as const, reason: 'the run does not map this day', ...lastMapped ? { last_mapped_utc: lastMapped } : {}, basis: basis(build, now) };
  // Steps between frames, from the run's own neighbours where the day holds one frame.
  const at = times.indexOf(frames[0]!.ms);
  const firstStep = frames.length > 1 ? frames[1]!.ms - frames[0]!.ms : (times[at + 1] ?? times[at]! + HOUR) - times[at]!;
  const lastStep = frames.length > 1 ? frames.at(-1)!.ms - frames.at(-2)!.ms : at > 0 ? times[at]! - times[at - 1]! : firstStep;
  const stepMs = Math.max(HOUR, firstStep, lastStep, ...frames.slice(1).map((hour, i) => hour.ms - frames[i]!.ms));
  // Steps of the day outside the run, at the run's step at that end: before its first frame (when it starts inside the day) and after its last (when it ends inside it).
  const outside = (start: number, end: number, size: number) => { const out: Array<ReturnType<typeof step>> = []; for (let ms = start; ms <= end; ms += size) out.push(step('', ms)); return out; };
  const startMs = frames[0]!.ms, endMs = frames.at(-1)!.ms;
  const all = [
    ...firstMs > from ? outside(startMs - firstStep * Math.floor((startMs - from) / firstStep), startMs - firstStep, firstStep) : [],
    ...frames,
    ...Date.parse(lastMapped!) < to ? outside(endMs + lastStep, to, lastStep) : []
  ].map((hour, index): Hour => ({ ...hour, index }));
  const hours = all.filter(hour => hour.id), beforeRun = all.filter(hour => !hour.id && hour.ms < startMs && !hour.past), afterRun = all.filter(hour => !hour.id && hour.ms > endMs);
  const afterAhead = afterRun.filter(hour => !hour.past), ahead = hours.filter(hour => !hour.past), past = all.filter(hour => hour.past);

  const grid = build.manifest.surfaces.find(surface => surface.kind === 'native')!.grid, geometry = prepareGridGeometry(grid), spacingM = gridSpacingM(grid);
  const metrics = geometry.rotationAndMetrics(place.lat, place.lon);
  const sides = { x: (metrics?.metersPerColumn ?? spacingM) / 1000, y: (metrics?.metersPerRow ?? spacingM) / 1000 };
  const lines = parts.has('convergence') && spacingM <= CONVERGENCE_LINE_MAX_SPACING_M;
  // Convergence lines read native cells: the largest radius whose padded box fits 120 cells (about 150 km on 3 km grids, 43 km on ICON-CH1 at 46°N).
  let lineRadiusKm = Math.min(radiusKm, (LINE_CELLS - 5) / 2 * Math.min(sides.x, sides.y));
  for (let i = 0, box = lines ? boxCells(grid, geometry, circleBox(place, lineRadiusKm), 1) : null; box && i < 4 && Math.max(box.width, box.height) > LINE_CELLS; i++) {
    lineRadiusKm *= (LINE_CELLS - 5) / (Math.max(box.width, box.height) - 5);
    box = boxCells(grid, geometry, circleBox(place, lineRadiusKm), 1);
  }
  const wantRain = parts.has('storms') || parts.has('rain'), lineHours = ahead.filter(hour => hour.daylight);
  const liftHours = parts.has('lift') ? lineHours.filter(hour => light.daylight(hour.ms)) : [];
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(AREA_MS)]);
  const asks = [
    ...wantRain && ahead.length ? [{ layer: 'precip-rate' as const, bounds: circleBox(place, radiusKm), frames: ahead.map(hour => hour.id), maxCells: AREA_CELLS }] : [],
    ...parts.has('lift') && liftHours.length ? [{ layer: 'thermal-velocity' as const, bounds: circleBox(place, radiusKm), frames: liftHours.map(hour => hour.id), maxCells: AREA_CELLS }] : [],
    ...lines && lineHours.length ? [{ layer: 'bl-convergence' as const, bounds: circleBox(place, lineRadiusKm), frames: lineHours.map(hour => hour.id), maxCells: LINE_CELLS, native: true }] : []
  ];
  return slot(options.signal, async () => {
    const results = asks.length ? await readFields(api, build, asks, AREA_REQUESTS, signal) : [];
    const rain = results.find(item => item.layer === 'precip-rate'), line = results.find(item => item.layer === 'bl-convergence');
    const lift = results.find(item => item.layer === 'thermal-velocity'), liftRead = lift && 'frames' in lift ? lift : null;
    const rainRead = rain && 'frames' in rain ? rain : null, lineRead = line && 'frames' in line ? line : null;
    const cellKm = rainRead ? Math.round(Math.max(sides.x, sides.y) * rainRead.stride * 10) / 10 : null;
    const rainCircle = rainRead ? lattice(rainRead, grid, geometry, place, radiusKm, sides) : null;
    const lineCircle = lineRead ? lattice(lineRead, grid, geometry, place, lineRadiusKm, sides) : null;
    const liftCircle = liftRead ? lattice(liftRead, grid, geometry, place, radiusKm, sides) : null;
    const unread = (read: FieldRead, circle: Lattice, list: readonly Hour[]) => list.filter(hour => {
      const frame = read.frames.get(hour.id);
      if (!frame) return true;
      for (let p = 0; p < circle.count; p++) if (circle.texels[p]! >= 0 && !frame.read[circle.texels[p]!]) return true;
      return false;
    });
    const hoursUnread = [...new Set([
      ...rainRead && rainCircle ? unread(rainRead, rainCircle, ahead) : [],
      ...lineRead && lineCircle ? unread(lineRead, lineCircle, lineHours) : [],
      ...liftRead && liftCircle ? unread(liftRead, liftCircle, liftHours) : []
    ])].sort((a, b) => a.ms - b.ms);
    let covered = 0;
    if (rainCircle) for (let p = 0; p < rainCircle.count; p++) if (rainCircle.texels[p]! >= 0) covered++;
    const day: Day = { ahead, holes: afterAhead.length > 0 || beforeRun.length > 0, early: beforeRun.length > 0, late: afterAhead.length > 0,
      lineGaps: [...beforeRun, ...afterAhead].filter(hour => hour.daylight), detail: request.detail === 'hours' };
    return {
      ...head,
      kind: 'ok' as const,
      run: build.manifest.buildId,
      basis: {
        ...basis(build, now),
        cell_km: cellKm,
        ...rainCircle ? { coverage_share: share(covered, rainCircle.count) } : {},
        convergence_radius_km: lines ? Math.round(lineRadiusKm) : null,
        step_h: Math.round(stepMs / HOUR),
        ...stepMs > HOUR ? { step_note: `up to ${Math.round(stepMs / HOUR)} hours between maps: storm bolts and lines between them are not seen; rain is averaged over the step` } : {},
        hours_from: all[0]!.label, hours_to: all.at(-1)!.label,
        hour_rule: 'rain and storm bolts at a time cover the step ending then (14:00 is 13:00-14:00); Convergence lines are at the time',
        ...light.sun ? {} : { hours_rule: '06:00-21:00: the sun does not rise or set that day' },
        past_hours: past.length ? spans(past) : 'none',
        before_run: beforeRun.length ? spans(beforeRun) : 'none',
        after_run: afterAhead.length ? spans(afterAhead) : 'none',
        hours_unread: hoursUnread.length ? spans(hoursUnread) : 'none',
        ...rainRead && rainRead.stride > 1 ? { coarse_cells: `each ${cellKm} km cell is the mean rain of those of its ${rainRead.stride}×${rainRead.stride} model cells that had rain data (as few as 1 in ${rainRead.stride}, fewer at the model's edge): rain in the rest is not seen. It carries the strongest storm bolt beneath it` } : {}
      },
      ...parts.has('storms') ? { storms: storms(rainRead, rain, rainCircle, build, day, cellKm) } : {},
      ...parts.has('rain') ? { rain: rainPart(rainRead, rain, rainCircle, day, cellKm) } : {},
      ...parts.has('convergence') ? { convergence: convergencePart(lineRead, line, lineCircle, place, grid, geometry, spacingM, lineHours, day) } : {},
      ...parts.has('lift') ? { lift: liftPart(liftRead, lift, liftCircle, sides, liftHours, day.lineGaps.filter(hour => light.daylight(hour.ms))) } : {},
      not_assessed: [
        ...afterRun.length ? [`after ${hours.at(-1)!.label}: the run ends`] : request.include_night ? [] : [`after ${hours.at(-1)!.label}: pass include_night for the night`],
        'rainy cells with no model CAPE (no bolt, as on the map)', 'storm motion and tracks: never call a storm approaching',
        'gust fronts and outflow', 'sea breeze', 'wave', 'foehn', 'valley wind', 'live observations', 'airspace'
      ]
    };
  });
}

type Missing = FieldRead | FieldMissing | undefined;
const whyMissing = (field: Missing) => !field || !('missing' in field) ? 'unread' : field.missing.replaceAll('-', '_');
/** Once the day is over nothing is left to look at. */
const NO_HOURS = 'no_hours_left' as const;
/** Nothing ahead in the run: `no_hours_left`, or not known while steps after the run are still ahead. */
const nothingAhead = (late: boolean) => late ? 'not_known' as const : NO_HOURS;

/* The median over equally spaced points gives equal area to each sample. Reuse sector storage across hours. */
function liftPart(read: FieldRead | null, field: Missing, circle: Lattice | null, sides: { x: number; y: number }, hours: readonly Hour[], gaps: readonly Hour[]) {
  if (!hours.length) return { available: true as const, bands: nothingAhead(!!gaps.length) };
  if (!read?.frames.size || !circle) return { available: false as const, reason: whyMissing(field) };
  const totals = new Uint32Array(COMPASS.length), counts = new Uint32Array(COMPASS.length);
  for (let p = 0; p < circle.count; p++) totals[circle.sectors[p]!]!++;
  const values = COMPASS.map((_, s) => new Uint16Array(totals[s]!)), unknown = [...gaps];
  const bands = hours.map(hour => {
    counts.fill(0);
    const frame = read.frames.get(hour.id);
    if (frame) for (let p = 0; p < circle.count; p++) {
      const t = circle.texels[p]!, s = circle.sectors[p]!;
      if (t < 0 || !frame.read[t]) continue;
      if ((frame.mosaic.flags[t]! & STATUS_MASK) === STATUS_VALID) values[s]![counts[s]!++] = frame.mosaic.values[t]!;
    }
    const medians = values.map((sector, s) => {
      const n = counts[s]!;
      if (!frame || !n) return 'not_known' as const;
      const sorted = sector.subarray(0, n).sort(), median = (sorted[(n - 1) >> 1]! + sorted[n >> 1]!) / 2;
      return Math.round((median - frame.mosaic.offset) / frame.mosaic.scale * 10) / 10;
    });
    if (!counts.some(n => n > 0)) unknown.push(hour);
    return { local_time: hour.label, median_w_star_mps: medians, read_share: values.map((_, s) => share(counts[s]!, totals[s]!)) };
  });
  return {
    available: true as const,
    cell_km: Math.round(Math.max(sides.x, sides.y) * read.stride * 10) / 10,
    measure: 'thermal velocity w* by direction from the place, including valid zeroes',
    sectors: COMPASS, bands,
    not_known_hours: unknown.length ? spans(unknown.sort((a, b) => a.index - b.index)) : 'none'
  };
}

/** Storm bolts in the circle per hour ahead, rings and the closest, as the map's bolt rule reads the rain field. */
function storms(read: FieldRead | null, field: Missing, circle: Lattice | null, build: PinnedBuild, { ahead, holes, early, late, detail }: Day, cellKm: number | null) {
  const lightning = LIGHTNING_MODELS.includes(build.manifest.model), scored = SCORED.has(build.manifest.model);
  const head = {
    lightning_modelled: lightning, skill_scored: scored,
    levels_meaning: lightning ? LEVELS_MEANING : { thunderstorm: LEVELS_MEANING.thunderstorm },
    skill: `Storm bolts mark model rain in unstable air. In a US summer check about 1 in 5 had lightning within 20 km and 30 min, and they caught about 1 in 3 lightning areas; this model's bolts are ${scored ? '' : 'not '}scored. Storms can form where there is no bolt, and a storm's gust front can arrive before its rain. No bolt is not a forecast of no storm.`
  };
  if (!ahead.length) return { ...head, storm_bolts: nothingAhead(late) };
  if (!read || !circle) return { ...head, storm_bolts: 'not_known' as const, reason: whyMissing(field) };
  const rings = RINGS_KM.filter(ring => ring <= circle.radiusKm);
  let closest: { at: number; direction: string; hour: string; level: string } | null = null, full = !holes;
  // Hours before the run may hold the first storm: with any ahead, every ring's first hour is not known.
  const ringFirst = new Map<number, string>(), ringUnknown = new Set<number>(early ? rings : []), boltHours: Hour[] = [], seen = new Set<number>(), rows: object[] = [];
  for (const hour of ahead) {
    const frame = read.frames.get(hour.id);
    let known = 0, flagged = 0, top = 0, best = -1, nearestLevel = 0;
    const ringRead = new Set(rings);
    for (let p = 0; p < circle.count; p++) {
      const texel = circle.texels[p]!, flags = frame && texel >= 0 && frame.read[texel] ? frame.mosaic.flags[texel]! : STATUS_OUTSIDE;
      const status = flags & STATUS_MASK, rate = status === STATUS_VALID ? (frame!.mosaic.values[texel]! - frame!.mosaic.offset) / frame!.mosaic.scale : null;
      const bolt = status === STATUS_OUTSIDE ? 0 : boltLevel(flags, rate, frame!.mosaic.stride);
      // Outside, or rain data missing with no bolt marked: whether a bolt was there is not known.
      if (!bolt && status !== STATUS_VALID) { for (const ring of rings) if (circle.edge[p]! <= ring) ringRead.delete(ring); continue; }
      known++;
      if (!bolt) continue;
      flagged++; top = Math.max(top, bolt); seen.add(bolt);
      if (closer(circle, p, best)) { best = p; nearestLevel = bolt; }
    }
    const nearest = circle.edge[best] ?? Infinity, direction = best < 0 ? '' : directionOf(circle, best);
    if (known < circle.count) full = false;
    if (top) {
      boltHours.push(hour);
      if (!closest || nearest < closest.at) closest = { at: nearest, direction, hour: hour.label, level: LEVELS[nearestLevel]! };
    }
    for (const ring of rings) {
      if (ringFirst.has(ring) || ringUnknown.has(ring)) continue;
      // A bolt after an unread hour may not be the first: that ring stays not_known.
      if (top && nearest <= ring) ringFirst.set(ring, hour.label);
      else if (!ringRead.has(ring)) ringUnknown.add(ring);
    }
    rows.push({ local_time: hour.label, read_share: share(known, circle.count), level: LEVELS[top]!, flagged_share: known ? share(flagged, known) : 'not_known',
      ...top ? { nearest_km: floorTo(nearest, 5), direction_from_place: direction, nearest_level: LEVELS[nearestLevel]! } : {} });
  }
  const verdict = boltHours.length ? 'some' as const : full ? 'none' as const : 'not_known' as const, open = verdict === 'not_known' ? 'not_known' as const : 'none' as const;
  return {
    ...head,
    storm_bolts: verdict,
    levels_seen: seen.size ? [...seen].sort((a, b) => a - b).map(level => LEVELS[level]!) : open,
    rings_km: rings,
    ...cellKm && cellKm > RINGS_KM[0]! ? { ring_resolution_km: Math.round(cellKm) } : {},
    first_storm_hour_within_km: Object.fromEntries(rings.map(ring => [ring, ringFirst.get(ring) ?? (ringUnknown.has(ring) || holes ? 'not_known' : 'none')])),
    bolt_hours: boltHours.length ? spans(boltHours) : open,
    closest: closest ? { km: floorTo(closest.at, 5), direction_from_place: closest.direction, hour: closest.hour, level: closest.level } : open,
    ...detail ? { hours: rows } : {}
  };
}

/** Rain in the circle per hour ahead: shares of the points with rain data, when and where it is wet, and the nearest heavy rain. */
function rainPart(read: FieldRead | null, field: Missing, circle: Lattice | null, { ahead, holes, early, late, detail }: Day, cellKm: number | null) {
  if (!ahead.length) return { available: true as const, wet_hours: nothingAhead(late) };
  if (!read || !circle) return { available: false as const, reason: whyMissing(field) };
  const heavyKm = Math.min(25, Math.floor(circle.radiusKm));
  let wettest: { hour: string; wet: number; valid: number } | null = null, gaps = holes;
  // Per sector: the first and last wet hour, whether the first and last hours read were wet, and whether an hour went unread before the first or after the last.
  const firstWet: Array<string | null> = Array(8).fill(null), lastWet: Array<string | null> = Array(8).fill(null), wetAtStart = Array<boolean>(8).fill(false), wetAtEnd = Array<boolean>(8).fill(false);
  const unknownBefore = Array<boolean>(8).fill(false), unknownSince = Array<boolean>(8).fill(false), wetHours: Hour[] = [], heavyNear: Hour[] = [], rows: object[] = [];
  for (const [index, hour] of ahead.entries()) {
    const frame = read.frames.get(hour.id);
    let valid = 0, wet = 0, heavy = 0, top = 0, best = -1;
    const sectorValid = Array<number>(8).fill(0), sectorWet = Array<number>(8).fill(0), sectorAll = Array<number>(8).fill(0);
    for (let p = 0; p < circle.count; p++) {
      const s = circle.sectors[p]!, texel = circle.texels[p]!;
      sectorAll[s]!++;
      if (!frame || texel < 0 || !frame.read[texel] || (frame.mosaic.flags[texel]! & STATUS_MASK) !== STATUS_VALID) continue;
      const { mosaic } = frame, mmh = (mosaic.values[texel]! - mosaic.offset) / mosaic.scale;
      valid++; sectorValid[s]!++;
      if (mmh >= WET_MMH) { wet++; sectorWet[s]!++; }
      if (mmh >= HEAVY_MMH) { heavy++; if (closer(circle, p, best)) best = p; }
      top = Math.max(top, mmh);
    }
    if (valid < circle.count) gaps = true;
    for (let s = 0; s < 8; s++) {
      const partial = sectorValid[s]! < sectorAll[s]!;
      if (sectorWet[s]) { if (!index) wetAtStart[s] = true; firstWet[s] ??= hour.label; lastWet[s] = hour.label; unknownSince[s] = false; }
      else if (partial) { if (!firstWet[s]) unknownBefore[s] = true; unknownSince[s] = true; }
      wetAtEnd[s] = !!sectorWet[s];
    }
    if (wet) wetHours.push(hour);
    if (wet && (!wettest || wet / valid > wettest.wet / wettest.valid)) wettest = { hour: hour.label, wet, valid };
    const nearest = circle.edge[best] ?? Infinity;
    if (nearest <= heavyKm) heavyNear.push(hour);
    const shares = valid ? { share_wet: share(wet, valid), share_heavy: share(heavy, valid) } : { share_wet: 'not_known', share_heavy: 'not_known' };
    rows.push({ local_time: hour.label, read_share: share(valid, circle.count), ...shares, heaviest_cell_mmh: valid ? Math.round(top * 10) / 10 : 'not_known',
      ...heavy ? { nearest_heavy_km: floorTo(nearest, 5), direction_from_place: directionOf(circle, best) } : {},
      share_wet_by_sector: Object.fromEntries(COMPASS.map((name, s) => [name, sectorValid[s] ? share(sectorWet[s]!, sectorValid[s]!) : 'not_known'])) });
  }
  // With an hour unread or outside the run, a dry answer is not known; a sector wet at the first or last hour read is wet_at_start or wet_to_end.
  const open = gaps ? 'not_known' as const : 'none' as const;
  return {
    available: true as const,
    measure: 'mean rain over each cell (cell_km); showers inside a cell are heavier; wet ≥ 0.1 mm/h, heavy ≥ 1 mm/h',
    wet_hours: wetHours.length ? spans(wetHours) : open,
    wettest_hour: wettest ? { hour: wettest.hour, share_wet: share(wettest.wet, wettest.valid) } : open,
    heavy_within_km: { km: heavyKm, hours: heavyNear.length ? spans(heavyNear) : open },
    ...cellKm && cellKm > RINGS_KM[0]! ? { ring_resolution_km: Math.round(cellKm) } : {},
    first_wet_hour_by_sector: Object.fromEntries(COMPASS.map((name, s) => [name,
      unknownBefore[s] || early || (!firstWet[s] && holes) ? 'not_known' : wetAtStart[s] ? 'wet_at_start' : firstWet[s] ?? 'dry'])),
    last_wet_hour_by_sector: Object.fromEntries(COMPASS.map((name, s) => [name,
      wetAtEnd[s] ? 'wet_to_end' : unknownSince[s] || late || (!lastWet[s] && holes) ? 'not_known' : lastWet[s] ?? 'dry'])),
    sector_note: 'model rain by sector; storms and showers move between hours',
    ...detail ? { hours: rows } : {}
  };
}

interface Line { bold: boolean; extent_km: number; axis: string; nearest_km: number; direction_from_place: string; ends?: number[][]; centre?: number[]; cut_at_edge?: true; bold_core_km?: number; near: number; region: number; host: number }
/**
 * Joins the valid texels of `mosaic` at or above `at` into regions, across a diagonal only where the tracer's saddle rule joins it.
 * Returns the region of the nearest such corner of the cell holding a point, or -1.
 */
function regions(mosaic: FieldMosaic, geometry: GridGeometry, at: number) {
  const { width: w, height: h, values, flags, stride, originX, originY } = mosaic, root = new Int32Array(w * h).fill(-1);
  const valid = (i: number) => (flags[i]! & STATUS_MASK) === STATUS_VALID;
  const find = (i: number) => { while (root[i] !== i) i = root[i] = root[root[i]!]!; return i; };
  const join = (a: number, b: number) => { root[find(a)] = find(b); };
  for (let i = 0; i < w * h; i++) if (valid(i) && values[i]! >= at) root[i] = i;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (root[i]! < 0) continue;
    if (x + 1 < w && root[i + 1]! >= 0) join(i, i + 1);
    if (y + 1 < h && root[i + w]! >= 0) join(i, i + w);
  }
  // Diagonal corners alone at or above the level join where the cell's mean is too, as the tracer's saddle rule (`SADDLES` in client-contours.ts) keeps them.
  const high = (i00: number, i10: number, i01: number, i11: number) => valid(i00) && valid(i10) && valid(i01) && valid(i11) && 0.25 * (values[i00]! + values[i10]! + values[i11]! + values[i01]!) >= at;
  for (let y = 0; y + 1 < h; y++) for (let x = 0; x + 1 < w; x++) {
    const i00 = y * w + x, i10 = i00 + 1, i01 = i00 + w, i11 = i01 + 1, a = root[i00]! >= 0, b = root[i10]! >= 0, c = root[i01]! >= 0, d = root[i11]! >= 0;
    if (a === d && b === c && a !== b && high(i00, i10, i01, i11)) join(a ? i00 : i10, a ? i11 : i01);
  }
  return (lat: number, lon: number): number => {
    const point = geometry.geographicToGrid(lat, normalizeLon(lon));
    if (!point) return -1;
    const tx = (point.x - (stride - 1) / 2) / stride - originX, ty = (point.y - (stride - 1) / 2) / stride - originY;
    let best = -1, bestD = Infinity;
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
      const x = Math.floor(tx) + dx, y = Math.floor(ty) + dy, d = Math.hypot(x - tx, y - ty);
      if (x >= 0 && y >= 0 && x < w && y < h && root[y * w + x]! >= 0 && d < bestD) { best = find(y * w + x); bestD = d; }
    }
    return best;
  };
}

/**
 * The tracer's lines on `mosaic`, one per ridge: a line per region of valid texels at or above its level, so both sides of a ridge
 * the box cuts, and a hole's ring inside it, are one. `host` is the thin region holding a bold ridge.
 */
function ridges(mosaic: FieldMosaic, grid: Grid, geometry: GridGeometry, spacingM: number, nearLon: number) {
  // Each level is labelled on its first lookup: an hour with no lines labels nothing.
  const [thin, bold] = CONVERGENCE_LINE_LEVELS.map(level => {
    let lookup: ReturnType<typeof regions> | undefined;
    return (lat: number, lon: number) => (lookup ??= regions(mosaic, geometry, lineValue(mosaic, spacingM, level)))(lat, lon);
  });
  const found = new Map<string, { bold: boolean; members: [number, number][][]; region: number; host: number }>();
  convergenceLines(mosaic, 'bl-convergence', grid, geometry).features.forEach((feature, index) => {
    const strong = feature.properties.strong, points = feature.geometry.coordinates.map(([lon, lat]) => [lonNear(lon, nearLon), lat] as [number, number]);
    const [lon, lat] = points[0]!, region = (strong ? bold : thin)!(lat, lon), key = region < 0 ? `-${index}` : `${strong}${region}`;
    const ridge = found.get(key);
    if (ridge) ridge.members.push(points); else found.set(key, { bold: strong, members: [points], region, host: strong ? thin!(lat, lon) : -1 });
  });
  return [...found.values()];
}

/** Whether `line` closes on itself. */
const isRing = (line: [number, number][]) => distanceM({ lat: line[0]![1], lon: line[0]![0] }, { lat: line.at(-1)![1], lon: line.at(-1)![0] }) < LINE_CLOSURE_M;

/**
 * Whether a ridge `length` from tip to tip (`spine`, in east-scaled degrees) is a line: length² over the area its largest outline
 * encloses reaches `LINE_MIN_ASPECT`. That ratio is a rectangle's length over width and a disc's 4/π; a ragged edge barely moves it.
 */
function elongated(rings: [number, number][][], length: number) {
  const k = Math.cos(rings[0]![0]![1] * Math.PI / 180);
  let area = 0;
  for (const ring of rings) {
    let twice = 0;
    ring.forEach(([lon, lat], i) => { const [lon2, lat2] = ring[(i + 1) % ring.length]!; twice += (lon * lat2 - lon2 * lat) * k; });
    area = Math.max(area, Math.abs(twice) / 2);
  }
  return length * length >= LINE_MIN_ASPECT * area;
}

/**
 * A ridge's axis and its two tips: the main direction of its outline's points, and the points farthest along it either way, `length`
 * apart. One outline can fold back on itself (a ridge ending inside the box is a U whose two ends sit side by side), so its own ends
 * say neither.
 */
function spine(points: [number, number][]) {
  const n = points.length, lon0 = points.reduce((sum, p) => sum + p[0], 0) / n, lat0 = points.reduce((sum, p) => sum + p[1], 0) / n, k = Math.cos(lat0 * Math.PI / 180);
  let xx = 0, yy = 0, xy = 0;
  for (const [lon, lat] of points) { const x = (lon - lon0) * k, y = lat - lat0; xx += x * x; yy += y * y; xy += x * y; }
  // Radians anticlockwise from east of the points' principal axis.
  const angle = Math.atan2(2 * xy, xx - yy) / 2, along = ([lon, lat]: [number, number]) => (lon - lon0) * k * Math.cos(angle) + (lat - lat0) * Math.sin(angle);
  const ends = points.reduce(([lo, hi], p) => [along(p) < along(lo) ? p : lo, along(p) > along(hi) ? p : hi], [points[0]!, points[0]!]);
  return { length: along(ends[1]!) - along(ends[0]!), axis: AXES[Math.floor((((90 - angle * 180 / Math.PI) % 180 + 180) % 180 + OCTANT_DEG / 2) / OCTANT_DEG) % AXES.length]!, ends };
}

/** Lines an hour lists, nearest first: it bounds the answer; `longest_bold` covers them all. */
export const LINES_PER_HOUR = 3;
const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Convergence lines within the circle per daylight hour ahead, from the map's own tracer at native cells. An hour with under half
 * its points evaluated is `not_evaluated` where most of the rest is stable, shallow or showery air (no-lift cells), else `not_known`.
 */
function convergencePart(read: FieldRead | null, field: Missing, circle: Lattice | null, place: Place, grid: Grid, geometry: GridGeometry, spacingM: number, lineHours: readonly Hour[], { lineGaps, detail }: Day) {
  const nothing = lineGaps.length ? 'not_known' as const : NO_HOURS;
  if (spacingM > CONVERGENCE_LINE_MAX_SPACING_M) return { available: false as const, reason: 'the map draws no Convergence lines on this grid' };
  if (!lineHours.length) return { available: true as const, line_hours: nothing };
  if (!read || !circle) return { available: false as const, reason: whyMissing(field) };
  const scale = convergenceScale(spacingM), levels = CONVERGENCE_LINE_LEVELS.map(level => Math.round(level * scale * 100) / 100), radiusKm = circle.radiusKm;
  const found: Hour[] = [], unknown: Hour[] = [], unevaluated: Hour[] = [], partly: Hour[] = [], rows: object[] = [];
  let longest: { extent_km: number; hour: string; axis: string; nearest_km: number; direction_from_place: string } | null = null, checkedClear = false;
  for (const hour of lineHours) {
    const frame = read.frames.get(hour.id);
    let valid = 0, noLift = 0;
    for (let p = 0; p < circle.count; p++) {
      const texel = circle.texels[p]!;
      if (!frame || texel < 0 || !frame.read[texel]) continue;
      const status = frame.mosaic.flags[texel]! & STATUS_MASK;
      if (status === STATUS_VALID) valid++; else if (status === STATUS_NO_LIFT) noLift++;
    }
    const evaluated = share(valid, circle.count);
    const traced = frame ? ridges(frame.mosaic, grid, geometry, spacingM, place.lon).map(({ bold, members, region, host }): Line => {
      // A ridge wholly inside the box closes on itself: a long one is a line, a blob or a round ring a patch.
      const points = members.flat(), { axis, ends, length } = spine(points), patch = members.every(isRing) && !elongated(members, length);
      const distances = points.map(([lon, lat]) => distanceM(place, { lat, lon }) / 1000);
      const near = Math.min(...distances), at = points[distances.indexOf(near)]!;
      const lons = points.map(point => point[0]), lats = points.map(point => point[1]);
      const edge = points.some(([lon, lat]) => {
        const point = geometry.geographicToGrid(lat, normalizeLon(lon)), { mosaic } = frame;
        return !point || point.x - mosaic.originX < LINE_EDGE_CELLS || point.y - mosaic.originY < LINE_EDGE_CELLS || mosaic.originX + mosaic.width - 1 - point.x < LINE_EDGE_CELLS || mosaic.originY + mosaic.height - 1 - point.y < LINE_EDGE_CELLS;
      });
      return {
        bold, extent_km: Math.round(extentM(points) / 1000),
        axis: patch ? 'patch' : axis,
        nearest_km: floorTo(near, 2), direction_from_place: near < 1 ? 'here' : COMPASS[sector(bearingDeg(place, { lat: at[1], lon: at[0] }))]!,
        ...patch ? { centre: [round2((Math.min(...lats) + Math.max(...lats)) / 2), round2(normalizeLon((Math.min(...lons) + Math.max(...lons)) / 2))] } : { ends: ends.map(([lon, lat]) => [round2(lat), round2(normalizeLon(lon))]) },
        ...edge ? { cut_at_edge: true as const } : {}, near, region, host
      };
    }).filter(line => line.near <= radiusKm) : [];
    // A bold ridge inside a thin one is that ridge's core: report it on the thin line.
    const thin = traced.filter(line => !line.bold), shown: Line[] = [...thin];
    for (const line of traced.filter(item => item.bold)) {
      const host = line.host < 0 ? undefined : thin.find(item => item.region === line.host);
      if (host) host.bold_core_km = Math.max(host.bold_core_km ?? 0, line.extent_km); else shown.push(line);
    }
    for (const line of traced) if (line.bold && (!longest || line.extent_km > longest.extent_km)) {
      longest = { extent_km: line.extent_km, hour: hour.label, axis: line.axis, nearest_km: line.nearest_km, direction_from_place: line.direction_from_place };
    }
    shown.sort((a, b) => a.near - b.near);
    const verdict = traced.length ? 'lines' : evaluated >= LINE_COVERAGE.minimum ? 'none' : noLift >= circle.count - valid - noLift ? 'not_evaluated' : 'not_known';
    if (verdict === 'none') checkedClear = true;
    if ((verdict === 'lines' || verdict === 'none') && evaluated < LINE_COVERAGE.partialBelow) partly.push(hour);
    if (verdict === 'lines') found.push(hour); else if (verdict === 'not_evaluated') unevaluated.push(hour); else if (verdict === 'not_known') unknown.push(hour);
    rows.push({ local_time: hour.label, evaluated_share: evaluated, lines: verdict === 'lines' ? shown.slice(0, LINES_PER_HOUR).map(({ near: _, region: __, host: ___, ...line }) => line) : verdict,
      ...shown.length > LINES_PER_HOUR ? { more_lines: shown.length - LINES_PER_HOUR } : {} });
  }
  return {
    available: true as const,
    experimental: true,
    meaning: 'a line of rising air in the model',
    levels_mps: { thin: levels[0], bold: levels[1] },
    min_line_km: Math.round(Math.max(LINE_MIN_EXTENT_M, LINE_MIN_CELLS * spacingM) / 1000),
    radius_km: Math.round(radiusKm),
    hours_checked: spans(lineHours),
    // With no line seen, the headline is only `none` when some hour was checked and clear.
    line_hours: found.length ? spans(found) : unknown.length || lineGaps.length ? 'not_known' : checkedClear ? 'none' : 'not_evaluated',
    not_evaluated_hours: unevaluated.length ? spans(unevaluated) : 'none',
    not_known_hours: unknown.length || lineGaps.length ? spans([...unknown, ...lineGaps].sort((a, b) => a.index - b.index)) : 'none',
    partly_evaluated_hours: partly.length ? spans(partly) : 'none',
    longest_bold: longest ?? 'none',
    ...detail ? { hours: rows } : {}
  };
}
