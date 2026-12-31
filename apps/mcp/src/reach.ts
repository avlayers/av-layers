/** One civil-day or hourly reading from the pinned XC map. */
import { ApiError, expectedDaylight, siteDay, zoneDateKey, type PinnedBuild } from '@av/client';
import { fetchXcTile } from '@av/client/xc';
import { prepareXcTile, sampleXc, solarDayIndices, xcDay, xcDayOf } from '@av/client/xc-sample';
import { normalizeLon } from '@av/contracts/geometry';
import { XC_MIN_KM, type XcShapeMode, type XcWindowMode } from '@av/contracts/layers';
import { XC_MAX_KM } from '@av/contracts/xc-polars';
import { renderedFrames } from '@av/contracts/publication';
import { XC_DETAIL_ZOOM, XC_OVERVIEW_ZOOM, xcTileAddr, type XcPolarId } from '@av/contracts/xc-file';
import { localDateTime, localTime, utcMinute } from './hours.ts';
import type { Options, Place } from './runs.ts';
import type { LaunchClient } from './upstream.ts';

interface ReachInput extends Place {
  readonly frame: string;
  readonly timeZone: string;
  readonly wing: XcPolarId;
  readonly shape: XcShapeMode;
  readonly window: XcWindowMode;
}

interface Reading {
  status: ReturnType<typeof sampleXc>['status'] | 'night' | 'not_ready';
  distance_km?: number;
  /** The map holds no longer distance. */
  at_least?: true;
  bearing_deg?: number;
  peak_utc?: string;
  peak_local?: string;
  past_peak?: boolean;
}

interface Reach extends Reading {
  linked_map?: Reading & { peak_date?: string };
  partial_day?: boolean;
  approximate?: boolean;
  hazard_hours_utc?: string[];
  hazard_hours_local?: string[];
  unread_hours_utc?: string[];
  unread_hours_local?: string[];
}

/** Capture the sample before the next tile lookup reuses its scratch record. */
function reading({ status, km, night, bearingDeg, peakMs }: ReturnType<typeof sampleXc>, { shape, timeZone }: ReachInput, now: number): Reading {
  if (night) return { status: 'night' };
  if (status !== 'valid') return { status };
  const result: Reading = { status, distance_km: km < 1 ? 0 : Math.round(km) };
  if (Math.round(km) >= XC_MAX_KM) result.at_least = true;
  if (km >= XC_MIN_KM && shape === 'open' && bearingDeg !== null) result.bearing_deg = bearingDeg;
  if (peakMs !== null) {
    result.peak_utc = new Date(peakMs).toISOString();
    result.peak_local = localTime(peakMs, timeZone) ?? result.peak_utc.slice(11, 16);
    result.past_peak = peakMs <= now;
  }
  return result;
}

export async function readReach(api: LaunchClient, build: PinnedBuild, input: ReachInput, options: Options): Promise<Reach> {
  const { lat, shape, timeZone } = input, lon = normalizeLon(input.lon);
  const frames = renderedFrames(build.manifest), selected = frames.find(f => f.id === input.frame);
  if (!selected) return { status: 'unavailable' };
  const addr = xcTileAddr(lat, lon), fetchTile = (z: number, x: number, y: number) =>
    fetchXcTile(api.xcOptions, build, { z, x, y, signal: options.signal });
  let tile;
  try {
    // Smaller models publish only an overview. Ask for the smaller detail tile first.
    tile = await fetchTile(XC_DETAIL_ZOOM, addr >> 8, addr & 255).catch(error => {
      if (error instanceof ApiError && error.status === 404 && error.code === 'no-xc') return fetchTile(XC_OVERVIEW_ZOOM, 0, 0);
      throw error;
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      if (error.code === 'xc-not-ready') return { status: 'not_ready' };
      if (error.code === 'no-xc') return { status: 'outside' };
    }
    throw error;
  }
  options.signal.throwIfAborted();
  const prep = prepareXcTile(tile, build), polar = tile.polars.indexOf(input.wing);
  const ref = Date.parse(selected.validTime), now = options.now();
  const date = zoneDateKey(ref, timeZone), day = input.window === 'day' ? siteDay(date, timeZone, input) : null;
  const time = day ? xcDay(prep, day.start, day.end) : prep.byFrame.get(selected.id);
  const result: Reach = reading(sampleXc(prep, lat, lon, time, shape, polar, true), input, now);
  if (tile.z === XC_OVERVIEW_ZOOM && tile.detailTiles?.includes(addr)) result.approximate = true;
  if (result.status === 'outside' || result.status === 'water') return result;
  if (day) {
    let mapped = 0;
    for (const f of frames) {
      const ms = Date.parse(f.validTime);
      if (ms < day.start || ms >= day.end) continue;
      const hour = sampleXc(prep, lat, lon, prep.byFrame.get(f.id), shape, polar, false);
      if (day.daylight(ms)) mapped++;
      if (hour.status === 'hazard') {
        (result.hazard_hours_utc ??= []).push(utcMinute(ms));
        const at = localDateTime(ms, timeZone);
        if (at) (result.hazard_hours_local ??= []).push(at);
      }
      if (hour.status === 'unavailable') {
        (result.unread_hours_utc ??= []).push(utcMinute(ms));
        const at = localDateTime(ms, timeZone);
        if (at) (result.unread_hours_local ??= []).push(at);
      }
    }
    const expected = expectedDaylight(day, build);
    result.partial_day = mapped < expected || !!result.unread_hours_utc;
    if (result.status === 'night' && expected > 0) result.status = 'unavailable';
    const solar = sampleXc(prep, lat, lon, solarDayIndices(prep, lon, xcDayOf(date, timeZone)), shape, polar, true);
    const linked = reading(solar, input, now);
    if (linked.status !== result.status || linked.distance_km !== result.distance_km
      || linked.peak_utc !== result.peak_utc || linked.bearing_deg !== result.bearing_deg) {
      result.linked_map = linked;
      if (solar.peakMs !== null) result.linked_map.peak_date = zoneDateKey(solar.peakMs, timeZone);
    }
  }
  return result;
}
