/** On-demand XC task suggestions (`fai`, `flat`, `oar`, `open`) from `/route-estimate`. */
import { ApiError } from '@av/client';
import { fetchRouteEstimate } from '@av/client/xc';
import { lonNear } from '@av/contracts/longitude';
import type { RouteEstimateResponse } from '@av/contracts/xc-route';
import { lengthOf, routeLine, type LatLon } from '@av/pilot';
import type { Clock } from '../../clock.ts';
import type { Choice, Standing, XcEstimate, XcPolar, XcTask } from '../../feed.ts';
import { blank, unserved, type Blank, type Reading } from '../../reading.ts';
import { isShown } from '../mapframe.ts';
import { DELAY_MS, type RequestCache } from '../requests.ts';
import { runsWith, type LiveRun, type Runs } from '../runs/index.ts';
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

function toEstimate(res: RouteEstimateResponse, run: LiveRun, origin: Standing, polar: XcPolar): XcEstimate {
  const originPlace: LatLon = { lat: origin.lat, lon: lonNear(origin.lon, 0) };
  const routes: XcTask[] = res.routes.map(route => {
    const last = route.turnpoints.length - 1;
    const positions = routeLine(
      route.turnpoints.map((tp, i) => (i === 0 || (route.closed && i === last) ? originPlace : tp))
    );
    const turnpoints = route.turnpoints.map((tp, i) => ({
      at: positions[i]!,
      ...(tp.name ? { name: tp.name } : {}),
      ...(tp.groundM !== undefined ? { groundM: tp.groundM } : {})
    }));
    const legSpeeds =
      route.legSpeedsKmh?.length === turnpoints.length - 1
        ? route.legSpeedsKmh.map(v => Math.max(0.5, v * KMH_TO_MPS))
        : undefined;
    const launchDwellS =
      route.launchDwellSeconds && route.launchDwellSeconds > 0 ? Math.round(route.launchDwellSeconds) : undefined;
    const metres = turnpoints.length > 1 ? lengthOf(turnpoints.map(tp => tp.at)) : route.distanceKm * 1000;
    return {
      mode: route.mode,
      closed: route.closed,
      metres,
      xcMultiplier: route.xcMultiplier,
      xcPoints: route.xcPoints,
      legShares: route.legShares,
      ...(legSpeeds ? { legSpeeds } : {}),
      ...(launchDwellS ? { launchDwellS } : {}),
      startMs: Date.parse(route.startTime),
      arrivalMs: Date.parse(route.arrivalTime),
      averageSpeedMps: route.averageSpeedKmh * KMH_TO_MPS,
      cruxClearanceM: route.cruxClearanceM,
      meanClimbMps: route.meanClimbMps,
      robustLate30m: route.robustLate30m,
      domainClipped: route.domainClipped,
      ...(route.windAdvisory ? { windAdvisory: true } : {}),
      turnpoints
    };
  });
  return {
    from: run,
    polar: res.polar ?? polar,
    trimSpeedMps: res.trimSpeedKmh * KMH_TO_MPS,
    localSolarDate: res.localSolarDate,
    recommendedMode: res.summary.recommendedMode,
    unflyableReason: res.summary.unflyableReason,
    routes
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
  const clientOpts = {
    baseUrl: server.baseUrl,
    request: server.request,
    now: server.now,
    requestTimeoutMs: server.requestTimeoutMs
  };
  const read = (origin: Standing, ms: number, polar: XcPolar, choice: Choice): Reading<XcEstimate> => {
    const lon = lonNear(origin.lon, 0);
    const place = lon === origin.lon ? origin : { ...origin, lon };
    const chain = runs.chain(place, choice, true);
    if (chain.state !== 'ready') return chain;
    const candidates = runsWith(chain.value, ms, clockOf(place));
    if (!candidates.length) return blank('outside');
    const finest = candidates.find(isShown);
    if (!finest) return unserved('map-days');
    const { run } = finest;
    if (run.isStored) return blank('offline');
    const rawGround = place.alt !== undefined && Number.isFinite(place.alt) ? Math.round(place.alt) : undefined;
    const ground = rawGround !== undefined && rawGround >= -500 && rawGround <= 9000 ? rawGround : undefined;
    const minute = Math.ceil(ms / 60_000);
    const key = [run.build.manifest.buildId, place.lat.toFixed(4), lon.toFixed(4), ground ?? '', minute, polar].join(
      '|'
    );

    return requests.read<XcEstimate>(
      'xc-routes',
      key,
      async (signal): Promise<XcEstimate | Blank> => {
        if (!isOnline()) return blank('offline');
        try {
          const res = await withXcRoom(server, requests, 'foreground', signal, () =>
            fetchEstimate(clientOpts, run.build, {
              lat: place.lat,
              lon,
              time: new Date(ms).toISOString(),
              polar,
              ...(ground !== undefined ? { ground } : {}),
              priority: 'foreground',
              signal
            })
          );
          signal.throwIfAborted();
          return toEstimate(res, run, place, polar);
        } catch (error) {
          if (signal.aborted) throw error;
          if (error instanceof ApiError) {
            if (error.status === 404 && error.code === 'outside-domain') return blank('outside');
            if (error.status === 400 && error.code === 'invalid-parameter') return blank('outside');
            if (error.status === 409 && error.code === 'product-unavailable') return unserved('layer');
          }
          throw error;
        }
      },
      { max: 12, wait: DELAY_MS, repeat: () => read(origin, ms, polar, choice) }
    );
  };
  return read;
}
