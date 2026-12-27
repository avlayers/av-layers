import { localMs, resolveAutoBuild, sampleFrameWindAtMsl, timeZoneOffsetMinutesAt, zoneClock, type PinnedBuild, type PointFrame } from '@av/client';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { PRODUCTS } from '@av/contracts/models';
import { DEFAULT_MODEL } from '@av/contracts/model-options';
import type { LayerId } from '@av/contracts/layers';
import type { ModelId } from '@av/contracts/publication';
import type { ProfileResponse } from '@av/contracts/point-products';
import { windFromComponents } from '@av/soaring';
import { sunriseSunsetInRange } from '@av/solar';
import { appLink, autoPicker, basis, covers, LIFT_LAYERS, pinnedBuild, today, type Api, type Options, type Place } from './forecast.ts';
import { degrees, localTime, round } from './hours.ts';

type Frame = ProfileResponse['frames'][number];
type Level = Frame['profile']['levels'][number];
/** An inversion: base and top are levels, rise in °C. */
export interface Layer { readonly base: number; readonly top: number; readonly rise: number; readonly strong: boolean }

const PRODUCT = new Map(PRODUCTS.map(product => [product.modelId, product]));
const HOUR_MS = 3_600_000;
/** Inversions are looked for this far above the model's ground; a rise under MIN_RISE_C is noise. */
const INVERSION_DEPTH_M = 4000, MIN_RISE_C = 0.3;
/** docs/science.md: a lid under 200 m above the model's ground never shields, so breaks follow only higher tops. */
const MIN_TRACKED_TOP_AGL_M = 200;
/** A dry reach this close to the model's ground means no thermals. */
const NO_THERMALS_AGL_M = 50;
/** docs/science.md shielding test, its temperature part only: a rise of 1 °C at 0.2 °C/100 m or more. */
const STRONG_RISE_C = 1, STRONG_GRADIENT_C_PER_M = 0.002;
/** A span is at most this many local clock hours, so a day stays a few kilobytes. */
export const MAX_SPAN_HOURS = 18;
const DEFAULT_HEIGHTS_AGL_M = [500, 1000, 1500, 2000];
const LAYERS: readonly LayerId[] = ['thermal-top-msl', 'wind-10m-u', 'wind-10m-v'];
const finite = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

/** Consecutive pairs of levels that both have the value: no reading across a gap. */
function pairs(levels: readonly Level[], value: (level: Level) => number | null) {
  const out: { z0: number; z1: number; a: number; b: number }[] = [];
  for (let i = 1; i < levels.length; i++) {
    const lo = levels[i - 1]!, hi = levels[i]!, a = value(lo), b = value(hi);
    if (finite(lo.heightM) && finite(hi.heightM) && finite(a) && finite(b)) out.push({ z0: lo.heightM, z1: hi.heightM, a, b });
  }
  return out;
}

/** Temperature at a height, linear between levels; null below the lowest level, above the top or across a gap. */
export function tempAt(levels: readonly Level[], z: number): number | null {
  const pair = pairs(levels, level => level.temperatureC).find(p => z >= p.z0 && z <= p.z1);
  return pair ? pair.a + (pair.b - pair.a) * (z - pair.z0) / (pair.z1 - pair.z0) : null;
}

/** Every 0 °C crossing going up: into freezing, and back above it (a warm layer aloft). */
export function freezingCrossings(levels: readonly Level[]) {
  const into: number[] = [], warm: number[] = [];
  for (const p of pairs(levels, level => level.temperatureC)) {
    const z = p.z0 + (p.z1 - p.z0) * p.a / (p.a - p.b);
    if (p.a > 0 && p.b <= 0) into.push(z);
    else if (p.a <= 0 && p.b > 0) warm.push(z);
  }
  return { into, warm };
}

/** Layers within INVERSION_DEPTH_M of the model's ground where temperature rises with height, single intervals kept. */
export function inversionLayers(levels: readonly Level[], groundM: number): Layer[] {
  const layers: Layer[] = [];
  type Run = { base: number; top: number; t0: number; t1: number };
  const close = (run: Run | null): Run | null => {
    const rise = run ? run.t1 - run.t0 : 0;
    if (run && rise >= MIN_RISE_C) layers.push({ base: run.base, top: run.top, rise, strong: rise >= STRONG_RISE_C && rise / (run.top - run.base) >= STRONG_GRADIENT_C_PER_M });
    return null;
  };
  let run: Run | null = null, lastTop: number | null = null;
  for (const p of pairs(levels, level => level.temperatureC)) {
    if (p.z0 - groundM > INVERSION_DEPTH_M) break;
    // A pair that doesn't start where the last ended crosses a gap.
    if (lastTop !== null && lastTop !== p.z0) run = close(run);
    run = p.b > p.a ? (run ? { ...run, top: p.z1, t1: p.b } : { base: p.z0, top: p.z1, t0: p.a, t1: p.b }) : close(run);
    lastTop = p.z1;
  }
  close(run);
  return layers;
}

/** The two lowest layers, and the lowest strong one when it isn't among them. */
export function listed(layers: readonly Layer[]): Layer[] {
  const out = layers.slice(0, 2), strong = layers.find(layer => layer.strong);
  return strong && !out.includes(strong) ? [...out, strong] : out;
}

/** Median spacing of levels in the lowest INVERSION_DEPTH_M above the model's ground. */
function levelSpacing(levels: readonly Level[], groundM: number): number | null {
  const gaps = pairs(levels, level => level.heightM).filter(p => p.z0 - groundM <= INVERSION_DEPTH_M).map(p => p.z1 - p.z0).sort((a, b) => a - b);
  return gaps.length ? gaps[Math.floor(gaps.length / 2)]! : null;
}

interface TrackHour { readonly time: string; readonly ms: number; readonly layers: readonly Layer[] | null; readonly thermalTopM: number | null; readonly groundM: number | null }

/**
 * When each strong inversion goes, from the first valid hour at or after `fromMs`: a layer is tracked once it is strong with
 * its top MIN_TRACKED_TOP_AGL_M or more above ground for two valid hours in a row (the two lowest such, by when first seen).
 * Gone: the first of two valid hours in a row with no layer overlapping its last matched one within `spacing`, or the hour
 * the thermals' dry reach gets to its top. Invalid hours (`layers` null) are skipped; one miss at the span's end is not gone.
 */
export function inversionBreaks(hours: readonly TrackHour[], fromMs: number, spacing: number) {
  const valid = hours.filter(hour => hour.layers !== null && hour.ms >= fromMs);
  if (!valid.length) return null;
  const overlap = (a: Layer, b: Layer) => Math.min(a.top, b.top) - Math.max(a.base, b.base) + spacing;
  const best = (hour: TrackHour, last: Layer) => hour.layers!.filter(other => other.rise >= MIN_RISE_C && overlap(other, last) > 0).sort((a, b) => overlap(b, last) - overlap(a, last))[0];
  const tracked: { first: Layer; seen: string; last: Layer; at: string; missed: string | null; gone: string | null; done: boolean }[] = [];
  for (const [index, hour] of valid.entries()) {
    for (const row of tracked.filter(row => !row.done)) {
      if (finite(hour.thermalTopM) && hour.thermalTopM >= row.last.top) { Object.assign(row, { gone: row.missed ?? hour.time, done: true }); continue; }
      const match = best(hour, row.last);
      if (match) Object.assign(row, { last: match, at: hour.time, missed: null });
      else if (row.missed) Object.assign(row, { gone: row.missed, done: true });
      else row.missed = hour.time;
    }
    const next = valid[index + 1];
    if (tracked.length >= 2 || !next || !finite(hour.groundM)) continue;
    for (const layer of hour.layers!) {
      if (tracked.length >= 2 || !layer.strong || layer.top - hour.groundM < MIN_TRACKED_TOP_AGL_M || tracked.some(row => overlap(row.last, layer) > 0)) continue;
      const confirmed = best(next, layer);
      if (confirmed?.strong) tracked.push({ first: layer, seen: hour.time, last: layer, at: hour.time, missed: null, gone: null, done: false });
    }
  }
  return { tracked_from: valid[0]!.time, rows: tracked.map(row => [round(row.first.base, -1), round(row.first.top, -1), row.seen, row.gone, row.at] as const) };
}

/** Wind as [from_deg, mps]; components for shear. */
function windAt(frame: Frame, msl: number) {
  const wind = sampleFrameWindAtMsl(frame as PointFrame, msl);
  if (!wind) return null;
  const rad = (wind.fromDeg ?? 0) * Math.PI / 180;
  return { fromDeg: wind.fromDeg, mps: wind.mps, u: -wind.mps * Math.sin(rad), v: -wind.mps * Math.cos(rad) };
}
const row = (frame: Frame, msl: number) => {
  const wind = windAt(frame, msl), temp = tempAt(frame.profile.levels, msl);
  return wind || temp !== null ? [wind ? degrees(wind.fromDeg) : null, wind ? round(wind.mps, 1) : null, round(temp, 1)] : null;
};

interface Shape { readonly heights: readonly number[]; readonly launchMslM?: number; readonly shearAglM?: readonly [number, number] }

/** One hour's facts; a profile that isn't valid gives only its status. */
function hourFacts(frame: Frame, shape: Shape) {
  const { profile } = frame, ground = profile.modelTerrainM;
  if (profile.status !== 'valid' || !finite(ground)) return { profile_status: profile.status };
  const layers = inversionLayers(profile.levels, ground), freezing = freezingCrossings(profile.levels);
  const lowest = profile.levels.find(level => finite(level.temperatureC) && finite(level.heightM));
  const top = frame.layers['thermal-top-msl'];
  const shear = shape.shearAglM && (() => {
    const [lo, hi] = shape.shearAglM!.map(agl => windAt(frame, ground + agl));
    return lo && hi ? round(Math.hypot(hi.u - lo.u, hi.v - lo.v), 1) : null;
  })();
  return {
    wind: shape.heights.map(agl => row(frame, ground + agl)),
    ...(shape.launchMslM === undefined ? {} : shape.launchMslM < ground ? { launch_below_model_ground: true } : { at_launch: row(frame, shape.launchMslM) }),
    ...(shear === undefined ? {} : { shear_mps: shear }),
    inversions: layers.length ? listed(layers).map(layer => [round(layer.base, -1), round(layer.top, -1), Math.floor(layer.rise * 10) / 10, layer.strong ? 1 : 0]) : 0,
    ...(freezing.into.length ? { freezing_msl_m: freezing.into.map(z => round(z, -1)) } : {}),
    ...(freezing.warm.length ? { warm_layer_msl_m: freezing.warm.map(z => round(z, -1)) } : {}),
    ...(lowest && lowest.temperatureC! < 0 ? { below_freezing_at_lowest_level: true } : {}),
    ...(freezing.into.length || freezing.warm.length ? {} : { no_freezing_crossing: true }),
    ...(top?.status !== 'valid' || !finite(top.value) ? {} : top.value - ground <= NO_THERMALS_AGL_M ? { no_thermals: true } : { thermal_top_msl_m: round(top.value, -1) })
  };
}

/** What a reader needs to read the hours' rows, and how fine the run's levels are. */
function legend(build: PinnedBuild, frame: Frame | undefined, now: number, shape: Shape) {
  const ground = frame?.profile.modelTerrainM ?? null, levels = frame?.profile.levels ?? [];
  const lowest = levels.find(level => finite(level.heightM))?.heightM;
  return {
    basis: { ...basis(build, now, ground), vertical: PRODUCT.get(build.manifest.model)?.capabilities.verticalCoordinate ?? null,
      lowest_level_agl_m: finite(ground) && finite(lowest) ? round(lowest - ground, -1) : null,
      level_spacing_m: finite(ground) ? round(levelSpacing(levels, ground), -1) : null },
    wind_heights_agl_m: shape.heights,
    wind_fields: ['from_deg', 'mps', 'temp_c'],
    inversion_fields: ['base_msl_m', 'top_msl_m', 'rise_c', 'strong']
  };
}

interface ColumnRequest extends Place {
  readonly time?: string; readonly date?: string; readonly from_local_hour?: number; readonly to_local_hour?: number;
  readonly heights_agl_m?: readonly number[]; readonly launch_msl_m?: number; readonly shear_agl_m?: readonly [number, number];
  readonly levels?: boolean; readonly model?: ModelId | 'auto'; readonly run?: string;
}

/** `time` as an instant: with an offset as written, without one as wall time at the place. */
function instant(time: string, timeZone: string): number {
  if (/(Z|[+-]\d{2}:\d{2})$/.test(time)) return Date.parse(time);
  const [day, clock] = time.split('T') as [string, string];
  const [hour, minute] = clock.split(':').map(Number) as [number, number];
  return localMs(day, hour * 60 + minute, timeZone);
}

const hourOf = (ms: number, timeZone: string) => Math.floor((zoneClock(ms, timeZone)?.minute ?? 0) / 60);
const offset = (minutes: number) => `${minutes < 0 ? '-' : '+'}${String(Math.floor(Math.abs(minutes) / 60)).padStart(2, '0')}:${String(Math.abs(minutes) % 60).padStart(2, '0')}`;

/** The span's hours: given ends stay; defaulted ones come from daylight and are clamped to MAX_SPAN_HOURS. */
export function spanHours(request: Pick<ColumnRequest, 'from_local_hour' | 'to_local_hour'>, date: string, timeZone: string, place: Place) {
  // Searched past midnight, so a sunset after it (64°N in June) is still found.
  const start = localMs(date, 0, timeZone), sun = sunriseSunsetInRange(place.lat, place.lon, start, start + 26 * HOUR_MS);
  const day = (ms: number | null | undefined) => ms == null ? null : zoneClock(ms, timeZone)?.day;
  const sunriseMs = day(sun?.sunrise) === date ? sun!.sunrise : null;
  const rise = sunriseMs === null ? 6 : hourOf(sunriseMs, timeZone);
  const set = sunriseMs === null ? 21 : day(sun?.sunset) === date ? hourOf(sun!.sunset, timeZone) : 23;
  let from = request.from_local_hour, to = request.to_local_hour, clamped = false;
  const clamp = (value: number, limit: number, up: boolean) => { const out = up ? Math.min(value, limit) : Math.max(value, limit); clamped ||= out !== value; return out; };
  if (from === undefined && to === undefined) { from = rise; to = clamp(Math.max(set, rise), rise + MAX_SPAN_HOURS - 1, true); }
  else if (to === undefined) to = clamp(set < from! ? 23 : set, from! + MAX_SPAN_HOURS - 1, true);
  else if (from === undefined) from = clamp(rise > to ? 0 : rise, to - MAX_SPAN_HOURS + 1, false);
  return { from: from!, to, clamped, riseHour: sunriseMs === null ? null : rise };
}

/** The build for a request: the one asked, or Auto's (the day's pick for a date, the instant's for a time). */
async function pick(api: Api, request: ColumnRequest, place: Place, timeZone: string, validMs: number, options: Options) {
  const pinned = request.model && request.model !== 'auto' ? request.model : null;
  if (pinned) return pinnedBuild(api, pinned, request.run, options.signal);
  if (request.date) return autoPicker(api, place, options.signal, options.now)(request.date, timeZone);
  const auto = await resolveAutoBuild(api, { ...place, validTimeMs: validMs, now: options.now, layers: LIFT_LAYERS, signal: options.signal });
  // Past every hourly map, the global model's outlook points, as point reads them.
  return auto?.build ?? await api.latest(DEFAULT_MODEL, { signal: options.signal });
}

const profileLayers = (build: PinnedBuild) => {
  const native = build.manifest.surfaces.find(surface => surface.kind === 'native')?.layers ?? [];
  const layers = LAYERS.filter(layer => native.includes(layer));
  return layers.length ? layers : native.slice(0, 1);
};

function context(request: ColumnRequest, options: Options) {
  const place = { lat: request.lat, lon: request.lon }, now = options.now();
  const zone = resolveSiteTimeZone(place.lat, place.lon), timeZone = zone.timeZone;
  const shape: Shape = { heights: request.heights_agl_m ?? DEFAULT_HEIGHTS_AGL_M, launchMslM: request.launch_msl_m, shearAglM: request.shear_agl_m };
  const pinned = request.model && request.model !== 'auto' ? request.model : null;
  const head = { now_utc: new Date(now).toISOString(), place: { lat: place.lat, lon: place.lon, time_zone: timeZone, time_zone_is_utc_fallback: zone.isUtcFallback } };
  return { place, now, timeZone, shape, pinned, head };
}

/** The `column` tool: the air above a place at one hour (`time`), or through a local day's hours from one run (`date`). */
export const columnForecast = (api: Api, request: ColumnRequest, options: Options) =>
  request.date !== undefined ? dayColumn(api, request, options) : hourColumn(api, request, options);

/** One hour's column, as the tool answered before days, plus the derived facts. */
export async function hourColumn(api: Api, request: ColumnRequest, options: Options) {
  const { place, now, timeZone, shape, pinned, head } = context(request, options);
  const validMs = instant(request.time!, timeZone), timeHead = { ...head, requested_utc: new Date(validMs).toISOString() };
  if (pinned && !covers(pinned, place)) return { ...timeHead, available: false as const, kind: 'not_covered', reason: 'that model does not cover this place' };
  const build = await pick(api, request, place, timeZone, validMs, options);
  if (!build) return { ...timeHead, available: false as const, kind: 'out_of_horizon', reason: 'no model covers this place at that time' };
  const frame = [...build.manifest.frames].reverse().find(candidate => Date.parse(candidate.validTime) <= validMs) ?? null;
  const last = Date.parse(build.manifest.frames.at(-1)?.validTime ?? '');
  if (!frame || validMs > last || validMs - Date.parse(frame.validTime) > 3 * HOUR_MS) {
    return { ...timeHead, available: false as const, kind: 'outside_run', reason: 'that time is outside this run', basis: basis(build, now) };
  }
  const response = await api.profile(build, { ...place, frames: [frame.id], layers: profileLayers(build), signal: options.signal });
  const hour = response.frames[0]!, profile = hour.profile;
  return {
    ...timeHead,
    available: true as const,
    run: build.manifest.buildId,
    ...legend(build, hour, now, shape),
    applied: { heights_agl_m: shape.heights, ...(shape.launchMslM === undefined ? {} : { launch_msl_m: shape.launchMslM }), ...(shape.shearAglM ? { shear_agl_m: shape.shearAglM } : {}) },
    valid_utc: hour.validTime,
    local_time: localTime(Date.parse(hour.validTime), timeZone),
    profile_status: profile.status,
    ...hourFacts(hour, shape),
    ...(request.levels ? { levels: profile.levels.map(level => {
      const wind = windFromComponents(level.uWindMps, level.vWindMps);
      return { pressure_hpa: round(level.pressureHpa, 1), height_msl_m: round(level.heightM), temp_c: round(level.temperatureC, 1),
        dew_point_c: round(level.dewPointC, 1), wind_from_deg: degrees(wind.directionDeg), wind_mps: round(wind.speedMps, 1) };
    }) } : {}),
    ...appLink(options.appOrigin, build, place, hour.validTime)
  };
}

/** A local day's hours from one run, with when each strong inversion goes. */
export async function dayColumn(api: Api, request: ColumnRequest, options: Options) {
  const ctx = context(request, options), { place, timeZone, shape, pinned, now } = ctx, date = request.date!;
  const span = spanHours(request, date, timeZone, place);
  const head = { ...ctx.head, date, applied: { from_local_hour: span.from, to_local_hour: span.to, ...(span.clamped ? { clamped: true } : {}),
    heights_agl_m: shape.heights, ...(shape.launchMslM === undefined ? {} : { launch_msl_m: shape.launchMslM }), ...(shape.shearAglM ? { shear_agl_m: shape.shearAglM } : {}) } };
  if (date < today(now, timeZone)) return { ...head, available: false as const, kind: 'past', reason: 'no past soundings are kept: point gives a past day at a named launch' };
  if (pinned && !covers(pinned, place)) return { ...head, available: false as const, kind: 'not_covered', reason: 'that model does not cover this place' };
  const build = await pick(api, request, place, timeZone, localMs(date, 13 * 60, timeZone), options);
  if (!build) return { ...head, available: false as const, kind: 'out_of_horizon', reason: 'no run reaches that day' };
  const inSpan = (ms: number) => { const clock = zoneClock(ms, timeZone); return clock?.day === date && clock.minute >= span.from * 60 && clock.minute < (span.to + 1) * 60; };
  const frames = build.manifest.frames.filter(frame => inSpan(Date.parse(frame.validTime)));
  const listedHours = new Set(frames.map(frame => hourOf(Date.parse(frame.validTime), timeZone)));
  const notInRun: string[] = [];
  for (let hour = span.from; hour <= span.to; hour++) if (!listedHours.has(hour)) notInRun.push(`${String(hour).padStart(2, '0')}:00`);
  if (!frames.length) return { ...head, available: false as const, kind: 'no_hours_in_run', reason: 'the run has none of those hours: ask other hours or another model', run: build.manifest.buildId, basis: basis(build, now) };
  const response = await api.profile(build, { ...place, frames: frames.map(frame => frame.id), layers: profileLayers(build), signal: options.signal });
  const offsets = new Set(response.frames.map(frame => timeZoneOffsetMinutesAt(Date.parse(frame.validTime), timeZone)));
  const shift = offsets.size > 1;
  const hours = response.frames.map(frame => {
    const ms = Date.parse(frame.validTime);
    return { local_time: localTime(ms, timeZone), ...(shift ? { valid_utc: frame.validTime } : {}), ...(ms + HOUR_MS <= now ? { past: true } : {}), ...hourFacts(frame, shape) };
  });
  const sample = response.frames.find(frame => frame.profile.status === 'valid') ?? response.frames[0];
  const ground = sample?.profile.modelTerrainM ?? null;
  const spacing = finite(ground) ? levelSpacing(sample!.profile.levels, ground) ?? 0 : 0;
  const track = response.frames.map(frame => {
    const ms = Date.parse(frame.validTime), top = frame.layers['thermal-top-msl'];
    const valid = frame.profile.status === 'valid' && finite(frame.profile.modelTerrainM);
    return { time: localTime(ms, timeZone)!, ms, layers: valid ? inversionLayers(frame.profile.levels, frame.profile.modelTerrainM!) : null,
      thermalTopM: top?.status === 'valid' && finite(top.value) ? top.value : null, groundM: frame.profile.modelTerrainM };
  });
  const breaks = inversionBreaks(track, span.riseHour === null ? -Infinity : localMs(date, span.riseHour * 60, timeZone), spacing);
  const lowestFreezing = track.flatMap((hour, index) => hour.layers === null ? [] : (freezingCrossings(response.frames[index]!.profile.levels).into.slice(0, 1)));
  const link = frames.find(frame => hourOf(Date.parse(frame.validTime), timeZone) >= Math.min(Math.max(13, span.from), span.to)) ?? frames[0]!;
  return {
    ...head,
    available: true as const,
    run: build.manifest.buildId,
    ...legend(build, sample, now, shape),
    utc_offset: offset(timeZoneOffsetMinutesAt(Date.parse(frames[0]!.validTime), timeZone)),
    ...(breaks ? { break_fields: ['base_msl_m', 'top_msl_m', 'first_seen', 'first_hour_gone', 'still_at'], tracked_from: breaks.tracked_from, inversion_breaks: breaks.rows.length ? breaks.rows : 0 } : {}),
    ...(lowestFreezing.length ? { freezing_range_msl_m: [round(Math.min(...lowestFreezing), -1), round(Math.max(...lowestFreezing), -1)] } : {}),
    ...(notInRun.length ? { not_in_run: notInRun } : {}),
    hours,
    ...appLink(options.appOrigin, build, place, link.validTime)
  };
}
