/** On-demand XC task suggestions (`fai`, `flat`, `oar`, `open`) from `/route-estimate`. */
import { MINUTE_MS } from '@av/air/math';
import { ApiError } from '@av/client';
import { fetchRouteEstimate } from '@av/client/xc';
import { lonNear } from '@av/contracts/longitude';
import { renderedFrames } from '@av/contracts/publication';
import { MAX_LAUNCH_ALT_M, MIN_LAUNCH_ALT_M, MIN_LEG_SPEED_MPS } from '@av/contracts/route-limits';
import { KPH_PER_MPS } from '@av/contracts/units';
import { xcEstimateStart, type RouteEstimateResponse } from '@av/contracts/xc-route';
import { lengthOf, routeLine, type LatLon } from '@av/pilot';
import { perObject } from '@av/air/cache';
import type { Clock } from '../../clock.ts';
import type { Choice, Standing, XcEstimate, XcPolar, XcUnflyableDetail, XcWindow } from '../../feed.ts';
import { blank, unserved, type Blank, type Reading } from '../../reading.ts';
import { momentIn } from '../frames.ts';
import { DELAY_MS, type RequestCache } from '../requests.ts';
import { beyondRuns, inOrder, type LiveRun, type Runs } from '../runs/index.ts';
import { withXcRoom, type XcServer } from './tiles.ts';

interface XcRoutesOptions {
  readonly server: XcServer;
  readonly requests: RequestCache;
  readonly runs: Runs;
  readonly clockOf: (place: LatLon) => Clock;
  readonly isOnline: () => boolean;
  readonly fetchEstimate?: typeof fetchRouteEstimate;
}

const KMH_TO_MPS = 1 / KPH_PER_MPS;
const validFramesOf = perObject((run: LiveRun) =>
  renderedFrames(run.build.manifest).map(f => ({ validMs: Date.parse(f.validTime) }))
);

function toUnflyableDetail(d: RouteEstimateResponse['summary']['unflyableDetail']): XcUnflyableDetail | undefined {
  if (!d) return undefined;
  const { windKmh, ...rest } = d;
  return windKmh !== undefined ? { ...rest, windMps: windKmh * KMH_TO_MPS } : rest;
}

function toEstimate(res: RouteEstimateResponse, run: LiveRun, origin: Standing, polar: XcPolar): XcEstimate {
  const toTask = (r: RouteEstimateResponse['routes'][number]) => {
    const last = r.turnpoints.length - 1;
    const pts = routeLine(r.turnpoints.map((tp, i) => (i === 0 || (r.closed && i === last) ? origin : tp)));
    const turnpoints = r.turnpoints.map((tp, i) => ({
      at: pts[i]!,
      ...(tp.name && { name: tp.name }),
      ...(tp.groundM !== undefined && { groundM: tp.groundM })
    }));
    const legSpeeds =
      r.legSpeedsKmh?.length === last
        ? r.legSpeedsKmh.map(v => Math.max(MIN_LEG_SPEED_MPS, v * KMH_TO_MPS))
        : undefined;
    const launchDwellS = (r.launchDwellSeconds ?? 0) > 0 ? Math.round(r.launchDwellSeconds!) : undefined;
    return {
      ...r,
      metres: lengthOf(r.closed && last === 4 ? [pts[1]!, pts[2]!, pts[3]!, pts[1]!] : pts) || r.distanceKm * 1000,
      ...(legSpeeds && { legSpeeds }),
      ...(launchDwellS && { launchDwellS }),
      startMs: Date.parse(r.startTime),
      arrivalMs: Date.parse(r.arrivalTime),
      averageSpeedMps: r.averageSpeedKmh * KMH_TO_MPS,
      turnpoints
    };
  };
  const unflyableDetail = toUnflyableDetail(res.summary.unflyableDetail);
  const endsMs = Date.parse(res.summary.forecastEndsAt ?? '');
  return {
    from: run,
    controlled: res.controlled,
    polar: res.polar ?? polar,
    trimSpeedMps: res.trimSpeedKmh * KMH_TO_MPS,
    localSolarDate: res.localSolarDate,
    recommendedMode: res.summary.recommendedMode,
    unflyableReason: res.summary.unflyableReason,
    ...(unflyableDetail && { unflyableDetail }),
    ...(Number.isFinite(endsMs) && { forecastEndsMs: endsMs }),
    routes: res.routes.map(toTask),
    ...(res.alternatives && { alternatives: res.alternatives.map(toTask) })
  };
}

export function createXcRoutes({
  server,
  requests,
  runs,
  clockOf,
  isOnline,
  fetchEstimate = fetchRouteEstimate
}: XcRoutesOptions) {
  const read = (
    origin: Standing,
    ms: number,
    polar: XcPolar,
    choice: Choice,
    startMode: XcWindow = 'hour',
    controlled?: XcEstimate['controlled']
  ): Reading<XcEstimate> => {
    const lon = lonNear(origin.lon, 0);
    const place = lon === origin.lon ? origin : { ...origin, lon };
    const chain = runs.chain(place, choice, true);
    if (chain.state !== 'ready') return chain;
    const now = server.now();
    let outside: Blank = blank('outside');
    let time = '';
    const run = inOrder(chain.value, ms, clockOf(place)).find(candidate => {
      if (ms > candidate.mapUntil) {
        if (momentIn(candidate.build, ms)) outside = unserved('map-days');
        return false;
      }
      const start = xcEstimateStart(ms, validFramesOf(candidate), place.lat, lon, startMode, now);
      time = start.time;
      return start.atMs !== null && momentIn(candidate.build, start.atMs);
    });
    if (!run) return beyondRuns(chain, outside);
    if (run.isStored) return blank('offline');
    const g = Math.round(place.alt ?? NaN);
    const ground = g >= MIN_LAUNCH_ALT_M && g <= MAX_LAUNCH_ALT_M ? g : undefined;
    const when = startMode === 'day' ? time : Math.ceil(ms / MINUTE_MS);
    const key = [run.buildId, place.lat.toFixed(4), lon.toFixed(4), ground, when, polar, controlled].join('|');

    return requests.read<XcEstimate>(
      'xc-routes',
      key,
      async (signal): Promise<XcEstimate | Blank> => {
        if (!isOnline()) return blank('offline');
        try {
          const res = await withXcRoom(server, requests, 'foreground', signal, () =>
            fetchEstimate(server, run.build, {
              lat: place.lat,
              lon,
              time,
              polar,
              ...(controlled && { controlled }),
              ...(ground !== undefined && { ground }),
              priority: 'foreground',
              signal
            })
          );
          signal.throwIfAborted();
          return toEstimate(res, run, place, polar);
        } catch (error) {
          if (!signal.aborted && error instanceof ApiError) {
            if (error.code === 'outside-domain' || error.code === 'invalid-parameter') return blank('outside');
            if (error.code === 'product-unavailable') return unserved('layer');
          }
          throw error;
        }
      },
      { max: 12, wait: DELAY_MS, repeat: () => read(origin, ms, polar, choice, startMode, controlled) }
    );
  };
  return read;
}
