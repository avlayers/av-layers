import * as z from 'zod';
import { resolveAutoBuild, timeZoneOffsetMinutesAt, type PinnedBuild } from '@av/client';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { nearestFrame } from '@av/client/route/model';
import { appendLinkedUnits, type LinkedUnits } from '@av/client/route/link';
import { renderedFrames, type ModelId } from '@av/contracts/publication';
import { mappedFrames } from './route.ts';
import { localTime } from './hours.ts';
import { AskError, appLink, basis, covers, LIFT_LAYERS, pinnedBuild, today, type Options, type Place } from './runs.ts';
import type { LaunchClient } from './upstream.ts';

export const TIMESTAMP = z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/)
  .refine(time => !Number.isNaN(Date.parse(`${time.slice(0, 10)}T00:00:00Z`)) && new Date(`${time.slice(0, 10)}T00:00:00Z`).toISOString().startsWith(time.slice(0, 10)), 'not a calendar date')
  .refine(time => !/[+-]\d{2}:\d{2}$/.test(time) || !Number.isNaN(Date.parse(time)), 'not a valid offset');

export interface Selection {
  model?: ModelId | 'auto';
  run?: string;
  units?: LinkedUnits;
  start?: string;
  date?: string;
}

export const iso = (ms: number) => new Date(ms).toISOString();
const DAY = 86_400_000;

/** Reject a missing or repeated civil time unless the caller chose the offset. */
export function instant(time: string, zone: string): number {
  if (/Z$|[+-]\d\d:\d\d$/.test(time)) return Date.parse(time);
  const local = Date.parse(time + 'Z');
  const offsets = new Set([local - DAY, local, local + DAY].map(ms => timeZoneOffsetMinutesAt(ms, zone)));
  const matches = [...offsets].map(offset => local - offset * 60_000)
    .filter(ms => ms + timeZoneOffsetMinutesAt(ms, zone) * 60_000 === local);
  if (matches.length !== 1) throw new AskError('Ambiguous or missing local hour. Give an explicit UTC offset or Z');
  return matches[0]!;
}

function mapFrame(build: PinnedBuild, ms: number) {
  const frames = renderedFrames(build.manifest);
  const id = nearestFrame(mappedFrames(build), ms);
  return frames.find(f => f.id === id);
}

export function mapLink(options: Options, build: PinnedBuild, place: Place, valid: string, units?: LinkedUnits) {
  const url = new URL(appLink(options.appOrigin, build, place, valid).app_url!);
  appendLinkedUnits(url.searchParams, units);
  return url;
}

/** One forecast, chosen at departure. A withdrawn pin cannot become a latest-run answer. */
export async function plan(api: LaunchClient, origin: Place, args: Selection, options: Options) {
  const { model, run, start } = args, now = options.now(), { signal } = options;
  const { timeZone, isUtcFallback } = resolveSiteTimeZone(origin.lat, origin.lon);
  const date = args.date ?? today(now, timeZone);
  const ms = instant(start ?? date + 'T12:00', timeZone);
  const context = {
    now_utc: iso(now), place: { lat: origin.lat, lon: origin.lon, time_zone: timeZone, time_zone_is_utc_fallback: isUtcFallback },
    units: args.units, ...(start ? { start_utc: iso(ms), start_local: localTime(ms, timeZone), past_start: ms < now } : { date })
  };
  let build;
  if (model && model !== 'auto') {
    if (!covers(model, origin)) return { failure: { ...context, model, run, kind: 'not_covered' } };
    build = await pinnedBuild(api, model, run, signal);
  } else {
    if (run) throw new AskError('Give the model with the run');
    build = (await resolveAutoBuild(api, { lat: origin.lat, lon: origin.lon, validTimeMs: ms, layers: LIFT_LAYERS, now: options.now, signal }))?.build;
  }
  if (!build) return { failure: { ...context, kind: 'not_mapped' } };
  const head = { ...context, run: build.manifest.buildId, ...basis(build, now) };
  const frame = start ? mapFrame(build, ms) : renderedFrames(build.manifest)
    .filter(f => today(Date.parse(f.validTime), timeZone) === date)
    .sort((a, b) => Math.abs(Date.parse(a.validTime) - ms) - Math.abs(Date.parse(b.validTime) - ms))[0];
  if (!frame) return { failure: { ...head, kind: 'not_mapped' } };
  return { head: { ...head, valid_utc: frame.validTime }, frame, build, ms, timeZone, date };
}
