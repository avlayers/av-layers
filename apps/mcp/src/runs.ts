import { DAY_MS as DAY, HOUR_MS, MINUTE_MS } from '@av/contracts/time';
import { classifyForecastDays, LIFT_LAYERS, lateRun, localMs, resolveAutoBuild, runCycle, timeZoneOffsetMinutesAt, zoneClock, type ApiClient, type GeoPoint, type PinnedBuild } from '@av/client';
import { withinGeographicBounds } from '@av/contracts/geometry';
import { getProduct } from '@av/contracts/models';
import { DEFAULT_MODEL } from '@av/contracts/model-options';
import { renderedFrames, type CatalogModelEntry, type ModelId } from '@av/contracts/publication';
import { localTime, round } from './hours.ts';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Local minutes. Prefer coverage through 18:00. A day must reach 13:00 to represent the afternoon. */
export const AFTERNOON = 13 * 60, LATE_DAY = 18 * 60;

export class AskError extends Error {}


/** Reject a missing or repeated civil time unless the caller chose the offset. */
export function instant(time: string, zone: string): number {
  if (/Z$|[+-]\d\d:\d\d$/.test(time)) return Date.parse(time);
  const local = Date.parse(time + 'Z');
  const offsets = new Set([local - DAY, local, local + DAY].map(ms => timeZoneOffsetMinutesAt(ms, zone)));
  const matches = [...offsets].map(offset => local - offset * MINUTE_MS)
    .filter(ms => ms + timeZoneOffsetMinutesAt(ms, zone) * MINUTE_MS === local);
  if (matches.length !== 1) throw new AskError('Ambiguous or missing local hour. Give an explicit UTC offset or Z');
  return matches[0]!;
}

export type Api = Pick<ApiClient, 'catalog' | 'latest' | 'run' | 'sample' | 'pointSeries' | 'profile'> & Partial<Pick<ApiClient, 'isWithdrawn'>>;
export type Place = Readonly<GeoPoint>;
export interface Options { readonly appOrigin: string; readonly now: () => number; readonly signal: AbortSignal }

/** An answer's opening: when it was asked, and the place with its time zone (`today` there where the answer has days). */
export const opening = (now: number, { lat, lon }: Place, zone: { readonly timeZone: string; readonly isUtcFallback: boolean }, today?: string) => ({
  now_utc: new Date(now).toISOString(), place: { lat, lon, time_zone: zone.timeZone, time_zone_is_utc_fallback: zone.isUtcFallback, ...today === undefined ? {} : { today } }
});

/** What a past day read from a kept run is: its forecast, how long before the day's afternoon (`AFTERNOON`) it was made, and the hour from which a run made during the day read it. */
export const pastRun = ({ manifest }: PinnedBuild, date: string, timeZone: string, hourlyFrom: number | undefined) => ({
  basis: 'forecast_not_observed' as const, lead_hours: Math.round((localMs(date, AFTERNOON, timeZone) - Date.parse(manifest.cycle)) / HOUR_MS),
  ...hourlyFrom === undefined ? {} : { partial_day: true, hourly_from: localTime(hourlyFrom, timeZone) }
});

/** Which run an answer read, how old its data is, when the next one starts, and the model's ground height at the place. */
export function basis(build: PinnedBuild, now: number, groundM: number | null = null) {
  const { manifest } = build, product = getProduct(manifest.model);
  // A nested model's data is as old as its forcing run (`runCycle`); lateness counts from its own cycle, as the app does.
  const dataMs = Date.parse(runCycle(manifest)), cycleMs = Date.parse(manifest.cycle), hours = product?.forecast.cycleHoursUtc ?? [];
  let next: number | null = null;
  for (let day = 0; day < 3 && next === null; day++) {
    const midnight = Date.UTC(new Date(cycleMs).getUTCFullYear(), new Date(cycleMs).getUTCMonth(), new Date(cycleMs).getUTCDate() + day);
    next = hours.map(hour => midnight + hour * HOUR_MS).find(ms => ms > cycleMs) ?? null;
  }
  return {
    model: manifest.model,
    model_label: product?.label ?? manifest.model,
    forced_by: product?.forcingModel ?? null,
    grid_km: product ? Math.round(product.nominalDxMeters / 100) / 10 : null,
    cycle_utc: new Date(dataMs).toISOString(),
    age_hours: Math.round((now - dataMs) / (HOUR_MS / 10)) / 10,
    late: lateRun(manifest.model, manifest.cycle, now),
    next_run_cycle_utc: next === null ? null : new Date(next).toISOString(),
    model_ground_m: round(groundM),
    attribution: product?.attribution ?? null
  };
}

/** A pinned map link only when the app can land on the exact hour. */
export function appLink(origin: string, build: PinnedBuild, place: Place, validTime: string) {
  const { model, buildId: run } = build.manifest;
  if (!renderedFrames(build.manifest).some(frame => frame.validTime === validTime)) return {};
  const params = new URLSearchParams({ model, ref: 'agl', lat: place.lat.toFixed(4), lon: place.lon.toFixed(4), z: '10', run, t: validTime,
    site: `${place.lat.toFixed(5)},${place.lon.toFixed(5)}` });
  return { app_url: `${origin}/v1/?${params}` };
}

export const today = (now: number, timeZone: string) => zoneClock(now, timeZone)?.day ?? new Date(now).toISOString().slice(0, 10);
export const weekday = (day: string) => WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()]!;

/** The build `model` names, at `run` when given. */
export async function pinnedBuild(api: Api, model: ModelId, run: string | undefined, signal: AbortSignal) {
  const latest = await api.latest(model, { signal });
  if (run && api.isWithdrawn?.(model, run)) throw new AskError('The selected run was withdrawn. Choose a new run');
  return !run || run === latest.manifest.buildId ? latest : api.run(model, run, { signal });
}

/** Whether `model`'s domain holds the place. */
export const covers = (model: ModelId, place: Place) => { const product = getProduct(model); return !product || withinGeographicBounds(place.lat, place.lon, product.bounds); };

/** The frames of `date` a run maps hourly or has as outlook points, as the `point` tool sorts them, with their times; `tail` holds a map day's three-hourly points past the hourly map. */
export function dayFrames({ manifest }: PinnedBuild, date: string, timeZone: string) {
  const mapped = new Set(renderedFrames(manifest).map(frame => frame.id));
  const day = classifyForecastDays(manifest.frames, index => mapped.has(manifest.frames[index]!.id), timeZone).find(row => row.day === date);
  const timed = (list: readonly number[]) => new Map(list.map(at => [at, Date.parse(manifest.frames[at]!.validTime)]));
  if (!day || day.kind === 'dropped') return null;
  return day.kind === 'map' ? { kind: day.kind, frames: timed(day.map), tail: timed(day.tail) } : { kind: day.kind, frames: timed([...day.map, ...day.tail]), tail: timed([]) };
}

/**
 * Auto's pick for one local day, the way the app picks for a time: at 18:00, else 13:00 when no model's map reaches 18:00.
 * Past every hourly map, the global model's outlook points reaching 13:00. Reads are shared across days.
 * Days `together` are to be compared, so one model gives them all: the pick for the last of them that is mapped to 18:00, for each it maps to 13:00.
 */
export function autoPicker(api: Api, place: Place, signal: AbortSignal, now: () => number, together: readonly string[] = []) {
  let catalog: Promise<CatalogModelEntry[]> | null = null;
  const latest = new Map<string, Promise<PinnedBuild>>(), samples = new Map<string, ReturnType<Api['sample']>>();
  const cached: Pick<ApiClient, 'catalog' | 'latest' | 'sample'> = {
    catalog: options => catalog ??= api.catalog(options),
    latest: (model, options) => {
      let pending = latest.get(model);
      if (!pending) latest.set(model, pending = api.latest(model, options));
      return pending;
    },
    sample: (build, request) => {
      const key = `${build.manifest.buildId}:${JSON.stringify(request, (name, field: unknown) => name === 'signal' ? undefined : field)}`;
      let pending = samples.get(key);
      if (!pending) samples.set(key, pending = api.sample(build, request));
      return pending;
    }
  };
  const at = async (day: string, minute: number, timeZone: string) => (await resolveAutoBuild(cached, { ...place, validTimeMs: localMs(day, minute, timeZone), now, layers: LIFT_LAYERS, signal }))?.build;
  let shared: Promise<PinnedBuild | null> | null = null;
  const forAll = async (timeZone: string) => {
    for (const day of together.toReversed()) { const build = await at(day, LATE_DAY, timeZone); if (build) return build; }
    return null;
  };
  return async (day: string, timeZone: string): Promise<PinnedBuild | null> => {
    const one = together.length > 1 ? await (shared ??= forAll(timeZone)) : null;
    const held = one && dayFrames(one, day, timeZone);
    if (held?.kind === 'map' && Math.max(...held.frames.values()) >= localMs(day, AFTERNOON, timeZone)) return one;
    for (const minute of [LATE_DAY, AFTERNOON]) {
      const build = await at(day, minute, timeZone);
      if (build) return build;
    }
    const global = await cached.latest(DEFAULT_MODEL, { signal });
    return Date.parse(global.manifest.frames.at(-1)?.validTime ?? '') >= localMs(day, AFTERNOON, timeZone) ? global : null;
  };
}
