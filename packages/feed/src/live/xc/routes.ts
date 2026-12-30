/** On-demand XC task suggestions (`fai`, `flat`, `oar`, `open`) from `/route-estimate`. */
import { ApiError } from '@av/client';
import { fetchRouteEstimate } from '@av/client/xc';
import { lonNear } from '@av/contracts/longitude';
import { xcDayStart, type RouteEstimateResponse } from '@av/contracts/xc-route';
import { lengthOf, routeLine, type LatLon } from '@av/pilot';
import { perObject } from '@av/sky/cache';
import type { Clock } from '../../clock.ts';
import type { Choice, Standing, XcEstimate, XcPolar, XcUnflyableDetail, XcWindow } from '../../feed.ts';
import { blank, unserved, type Blank, type Reading } from '../../reading.ts';
import { momentIn } from '../frames.ts';
import { isShown } from '../mapframe.ts';
import { DELAY_MS, type RequestCache } from '../requests.ts';
import { inOrder, type LiveRun, type Runs } from '../runs/index.ts';
import { withXcRoom, type XcServer } from './tiles.ts';

interface XcRoutesOptions {
  readonly server: XcServer;
  readonly requests: RequestCache;
  readonly runs: Runs;
  readonly clockOf: (place: LatLon) => Clock;
  readonly isOnline: () => boolean;
  readonly fetchEstimate?: typeof fetchRouteEstimate;
}

const KMH_TO_MPS = 1 / 3.6;
const validFramesOf = perObject((run: LiveRun) =>
  run.build.manifest.frames.map(f => ({ validMs: Date.parse(f.validTime) })).filter(f => f.validMs <= run.mapUntil)
);

function toUnflyableDetail(d: RouteEstimateResponse['summary']['unflyableDetail']): XcUnflyableDetail | undefined {
  if (!d) return undefined;
  const { windKmh, ...rest } = d;
  return windKmh !== undefined ? { ...rest, windMps: windKmh * KMH_TO_MPS } : rest;
}

function toEstimate(res: RouteEstimateResponse, run: LiveRun, origin: Standing, polar: XcPolar): XcEstimate {
  const originPlace: LatLon = { lat: origin.lat, lon: lonNear(origin.lon, 0) };
  const unflyableDetail = toUnflyableDetail(res.summary.unflyableDetail);
  return {
    from: run,
    controlled: res.controlled,
    polar: res.polar ?? polar,
    trimSpeedMps: res.trimSpeedKmh * KMH_TO_MPS,
    localSolarDate: res.localSolarDate,
    recommendedMode: res.summary.recommendedMode,
    unflyableReason: res.summary.unflyableReason,
    ...(unflyableDetail && { unflyableDetail }),
    routes: res.routes.map(r => {
      const last = r.turnpoints.length - 1;
      const pts = routeLine(r.turnpoints.map((tp, i) => (i === 0 || (r.closed && i === last) ? originPlace : tp)));
      const turnpoints = r.turnpoints.map((tp, i) => ({
        at: pts[i]!,
        ...(tp.name && { name: tp.name }),
        ...(tp.groundM !== undefined && { groundM: tp.groundM })
      }));
      const legSpeeds =
        r.legSpeedsKmh?.length === last ? r.legSpeedsKmh.map(v => Math.max(0.5, v * KMH_TO_MPS)) : undefined;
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
    })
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
    let pointOnly = false;
    let selected;
    for (const run of inOrder(chain.value, ms, clockOf(place))) {
      if (ms > run.mapUntil) {
        if (momentIn(run.build, ms)) pointOnly = true;
        continue;
      }
      const start =
        startMode === 'day'
          ? xcDayStart(ms, validFramesOf(run), place.lat, lon, now)
          : { atMs: ms, time: new Date(ms).toISOString() };
      const moment = start.atMs === null ? null : momentIn(run.build, start.atMs);
      if (moment && isShown({ run, moment })) {
        selected = { run, time: start.time };
        break;
      }
    }
    if (!selected) return pointOnly ? unserved('map-days') : blank('outside');
    const { run, time } = selected;
    if (run.isStored) return blank('offline');
    const g = Math.round(place.alt ?? NaN);
    const ground = g >= -500 && g <= 9000 ? g : undefined;
    const key = `${run.build.manifest.buildId}|${place.lat.toFixed(4)}|${lon.toFixed(4)}|${ground ?? ''}|${startMode === 'day' ? time : Math.ceil(ms / 60_000)}|${polar}|${controlled ?? ''}`;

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
