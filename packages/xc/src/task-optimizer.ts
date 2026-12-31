/** Multi-mode (`fai`, `flat`, `oar`, `open`) XC task optimizer over `buildCandidateGraph` and `createChainEvaluator`. */
import { MIN_CEILING_M, MAX_CEILING_M, MIN_FLIGHT_LEVEL, MAX_FLIGHT_LEVEL } from '@av/contracts/route-limits';
import { HOUR_MS } from '@av/contracts/time';
import { KPH_PER_MPS } from '@av/contracts/units';
import { bearingDeg, destinationPoint, distanceM, METRES_PER_DEGREE, normalizeLon, type GeographicPoint } from '@av/contracts/geometry';
import type { XcPolarId } from '@av/contracts/layers';
import {
  FAI_MIN_LEG_SHARE, FAI_SCORE_MIN_LEG_SHARE, FLAT_MIN_LEG_SHARE, XC_MULTIPLIERS,
  type RouteEstimateResponse, type SuggestedXcRoute, type UnflyableDetail, type UnflyableReason, type XcQueryMode, type XcRouteMode
} from '@av/contracts/xc-route';
import { buildCandidateGraph, linkVertices, type CandidateVertex } from './candidate-graph.ts';
import {
  classifyHardHazard, isHardHazard, solveXcOpenGrid,
  type HardHazardClassification, type SolveXcGridOptions, type SolvedXcFields, type WeatherHazardCause
} from './grid-solver.ts';
import {
  SCORE_EPSILON_M, BELOW_SEA_LAND_M, DANGER_FACTOR, LATE_START_MS, MAX_BASE_DETOUR, MIN_LEG_M, MIN_TASK_M,
  MIN_THERMAL_MPS, PROBE_BEARINGS_DEG, ROUTE_CLEARANCE_M
} from './flight.ts';
import { CLOUD_LAND_MIN_M } from '@av/contracts/wind-data';
import { locateLatticePoint, type XcLattice } from './lattice.ts';
import { closedSubTriPts, createChainEvaluator, prepareLaunch, resolveOriginAir } from './leg-evaluator.ts';
import { effectiveXcAirspeedMps, resolveXcPolar } from './polar.ts';

const round5 = (v: number) => Math.round(v * 1e5) / 1e5;

// Ranking weights, with soft avoidance of danger airspace per docs/decisions/0015-xc-airspace-danger-soft-avoidance.md.
// Three-turn ridge candidates (#1774). Weight the perimeter by the middle turn before full evaluation.
const TURN_BASE = 0.75, TURN_WEIGHT = 0.015, MAX_TURN_SCORE = 20;
const MIN_CLEARANCE_FACTOR = 0.75, REFERENCE_CLEARANCE_M = 600;
const LATE_FAILURE_FACTOR = 0.93, WIND_PENALTY = 0.20, DANGER_PENALTY = 0.15;
const ARRIVAL_BONUS_PER_HOUR = 0.002;
const MAX_CLEARANCE_BOOST = 1.15;
const MAX_ROBUST_BOOST = 1.07;
const MAX_RANK_MULTIPLIER = MAX_CLEARANCE_BOOST * MAX_ROBUST_BOOST;
const MAX_ARRIVAL_BONUS = 0.02;
/**
 * Additive headroom for distance-based rank upper bounds.
 * Covers both `Math.round` steps in `leg-evaluator.ts` (`xcPoints`, up to `(0.5 * mult + 0.5) / 100` pt)
 * scaled by `MAX_RANK_MULTIPLIER`, plus `MAX_ARRIVAL_BONUS`.
 */
const RANK_PRUNE_ALLOWANCE = 0.1;

/** An alternative ranks at least this share of the best of its type, */
const ALTERNATIVE_RANK = 0.85;
/** and has a turnpoint this share of the best route's length away from the line of the routes before it, or they have one from its line. */
const ALTERNATIVE_APART = 0.15;
const MAX_ALTERNATIVES = 2;
/** The finer search moves the turnpoints of `REFINE_SEEDS` routes of a type by a share of the route, halved once no move ranks higher. */
const REFINE_SEEDS = 3, REFINE_FIRST = 0.3, REFINE_LAST = 0.04, REFINE_MOVES = 14, REFINE_EVALS = 2000;

const MAX_OPEN_TURN_DEG = 55, MIN_OPEN_EXTENSION = 1.25;
const MIN_CLOSED_SEARCH_M = 60_000, CLOSED_REACH_FACTOR = 3.1;
const BASE_BANDS = 6, BASES_PER_BAND = 5, MIN_BASE_SEARCH_M = 10_000;
const turnDeg = (a: CandidateVertex, b: CandidateVertex): number => {
  const d = Math.abs(a.azDeg - b.azDeg);
  return d > 180 ? 360 - d : d;
};
/** Whether an open route through `mid` carries on away from launch to `far`. */
const keepsGoing = (mid: CandidateVertex, far: CandidateVertex): boolean => turnDeg(mid, far) <= MAX_OPEN_TURN_DEG && far.distM > mid.distM * MIN_OPEN_EXTENSION;

/** Metres from `at` to the leg `a`–`b`, on the plane around `at`. */
function offLegM(at: GeographicPoint, a: GeographicPoint, b: GeographicPoint): number {
  const k = Math.cos(at.lat * Math.PI / 180), [ax, bx] = [a, b].map(p => normalizeLon(p.lon - at.lon) * k) as [number, number], ay = a.lat - at.lat, by = b.lat - at.lat;
  const dx = bx - ax, dy = by - ay, t = Math.min(1, Math.max(0, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(ax + t * dx, ay + t * dy) * METRES_PER_DEGREE;
}

interface FlownRoute {
  readonly route: SuggestedXcRoute;
  readonly rank: number;
  /** Start hour, as a frame index. */
  readonly f0: number;
}

const rankUpperBound = (scoredM: number, mult: number): number =>
  (scoredM / 1000) * mult * MAX_RANK_MULTIPLIER + RANK_PRUNE_ALLOWANCE;
const minScoredMForRank = (cut: number, mult: number): number =>
  cut > 0 ? ((cut - RANK_PRUNE_ALLOWANCE) / (mult * MAX_RANK_MULTIPLIER)) * 1000 : 0;

interface SuggestXcOptions extends Pick<SolveXcGridOptions, 'checkpoint' | 'onAllocateBytes'> {
  readonly mode?: XcQueryMode;
  readonly polar?: XcPolarId;
  readonly speedKmh?: number;
  readonly preferredStartMs?: number | null;
  readonly solved?: SolvedXcFields;
  readonly maxEvaluations?: number;
}

/** Start hours searched first. The others get a turn if these find nothing, or to better a closed route searched for alone. */
const MAX_STARTS = 5;
const CORE_MIN_FRAMES = 6, CORE_TRIM_SHARE = 0.2, CORRIDOR_RADIUS_CELLS = 2, BLOCKED_SHARE = 0.6;
const START_MIN_SPEED_MPS = 1.5, OPEN_WIND_FACTOR = 0.88, CLOSED_WIND_FACTOR = 0.7;
const START_MIN_TIME_S = 1800, START_MAX_TIME_S = 14_400, EARLY_START_SHARE = 0.6;
const DEFAULT_EVALUATIONS = 36_000, FALLBACK_SHARE = 0.65, MIN_RETRY_EVALUATIONS = 1500;
const MAX_BASE_SHARE = 0.52, MIN_BASE_ANGLE_DEG = 148;
const MIN_VERTEX_ANGLE_DEG = 22, MAX_VERTEX_ANGLE_DEG = 172;
/** Whether two turnpoints and the launch make a triangle, and not nearly a line. */
const isWide = (azDeg: number): boolean => azDeg >= MIN_VERTEX_ANGLE_DEG && azDeg <= MAX_VERTEX_ANGLE_DEG;

function rankRoute(r: SuggestedXcRoute, lastDaylightMs: number, robust: boolean, windHazShare: number, dangerShare: number): number {
  const dangerFactor = r.dangerAirspace ? DANGER_FACTOR - DANGER_PENALTY * dangerShare : 1;
  const base = r.xcPoints * Math.min(MAX_CLEARANCE_BOOST, Math.max(MIN_CLEARANCE_FACTOR, r.cruxClearanceM / REFERENCE_CLEARANCE_M)) * (robust ? MAX_ROBUST_BOOST : LATE_FAILURE_FACTOR)
    * (1 - WIND_PENALTY * windHazShare) * dangerFactor;
  const bufferHrs = Math.max(0, (lastDaylightMs - Date.parse(r.arrivalTime)) / HOUR_MS);
  return base + Math.min(MAX_ARRIVAL_BONUS, bufferHrs * ARRIVAL_BONUS_PER_HOUR);
}

export function suggestXcRoutes(
  lattice: XcLattice,
  origin: { readonly lat: number; readonly lon: number; readonly name?: string; readonly groundM?: number | null },
  options: SuggestXcOptions = {}
): RouteEstimateResponse {
  options.checkpoint?.();
  const polar = resolveXcPolar(options.polar, options.speedKmh);
  const {
    columns: C, rows: R, frames, covered, land, hazard, windOnlyHazard,
    unavailable, daylight, ceilingM, climbMps, crestM, windU, windV, wrapLongitude
  } = lattice;
  const cells = C * R, F = frames.length;
  const hardHaz = (fc: number, term = false): boolean => isHardHazard(lattice, fc, polar, true, term);
  const origLoc = locateLatticePoint(lattice, origin.lat, origin.lon);
  const oCell = origLoc.cell;
  const oLat = round5(origin.lat), oLon = round5(normalizeLon(origin.lon));
  const originAir = resolveOriginAir(lattice, polar, oCell, oLat, oLon, origin.groundM, origLoc);
  const { gnd: originGnd, lGnd, airMax: oAirMax, reqAlt, effCrest, safeExitMask } = originAir;
  const originTp = { lat: oLat, lon: oLon, ...(origin.name ? { name: origin.name } : {}), groundM: originGnd };

  const reply = (
    reason: UnflyableReason | null,
    routes: SuggestedXcRoute[] = [],
    best?: ReadonlyMap<XcRouteMode, FlownRoute>,
    detail?: UnflyableDetail,
    alternatives: SuggestedXcRoute[] = []
  ): RouteEstimateResponse => {
    const openR = best?.get('open')?.route, topR = routes[0];
    return {
      version: 1, model: lattice.model, buildId: lattice.buildId,
      origin: originTp,
      localSolarDate: lattice.localSolarDate,
      ...(polar.id !== 'custom' ? { polar: polar.id } : {}),
      trimSpeedKmh: Math.round(polar.trimSpeedKmh * 10) / 10,
      summary: {
        maxOpenKm: openR?.distanceKm ?? 0,
        maxFaiTriangleKm: best?.get('fai')?.route.distanceKm ?? 0,
        maxFlatTriangleKm: best?.get('flat')?.route.distanceKm ?? 0,
        maxOutAndReturnKm: best?.get('oar')?.route.distanceKm ?? 0,
        recommendedMode: topR?.mode ?? null,
        bestStartFrame: topR?.startFrame ?? null,
        bestBearingDeg: openR && openR.turnpoints.length >= 2 ? Math.round(bearingDeg(openR.turnpoints[0]!, openR.turnpoints.at(-1)!)) % 360 : null,
        unflyableReason: reason,
        ...(!routes.length && detail ? { unflyableDetail: detail } : {})
      },
      routes,
      ...(alternatives.length ? { alternatives } : {})
    };
  };

  if (!F) return reply('no-daylight', [], undefined, { cause: 'no-daylight' });
  if (origLoc.clipped || !covered[oCell]) return reply('outside-domain', [], undefined, { cause: 'outside-domain' });
  let workLattice = lattice;
  if (!land[oCell]) {
    const gIn = origin.groundM;
    if (gIn != null && gIn >= BELOW_SEA_LAND_M && gIn <= CLOUD_LAND_MIN_M) return reply('outside-domain', [], undefined, { cause: 'outside-domain' });
    let coastalOk = Number.isFinite(crestM[oCell]!) && crestM[oCell]! > CLOUD_LAND_MIN_M * 0.5;
    if (!coastalOk && gIn != null && (gIn > CLOUD_LAND_MIN_M || gIn < BELOW_SEA_LAND_M)) {
      const r0 = (oCell / C) | 0, c0 = oCell - r0 * C;
      for (let dr = -1; dr <= 1 && !coastalOk; dr++) {
        const nr = r0 + dr;
        if (nr < 0 || nr >= R) continue;
        for (let dc = -1; dc <= 1; dc++) {
          let nc = c0 + dc;
          if (wrapLongitude) nc = ((nc % C) + C) % C;
          else if (nc < 0 || nc >= C) continue;
          const ni = nr * C + nc;
          if (covered[ni] && land[ni]) { coastalOk = true; break; }
        }
      }
    }
    if (!coastalOk) return reply('outside-domain', [], undefined, { cause: 'outside-domain' });
    const coastalLand = land.slice();
    coastalLand[oCell] = 1;
    workLattice = { ...lattice, land: coastalLand };
  }

  const dayFrames: number[] = [];
  for (let f = 0; f < F; f++) if (daylight[f * cells + oCell]) dayFrames.push(f);
  if (!dayFrames.length) return reply('no-daylight', [], undefined, { cause: 'no-daylight' });

  let minF = 0;
  if (options.preferredStartMs != null && Number.isFinite(options.preferredStartMs)) {
    minF = F;
    for (let i = 0; i < F; i++) if (frames[i]!.validMs >= options.preferredStartMs) { minF = i; break; }
  }
  const elig = dayFrames.filter(f => f >= minF);
  if (!elig.length) return reply('no-daylight', [], undefined, { cause: 'no-daylight' });
  if (oAirMax < reqAlt) {
    const blk = workLattice.airspace?.blockingCeiling?.(oLat, oLon, lGnd);
    const boundedCeil = (m: number, datum: 'MSL' | 'AGL'): UnflyableDetail => {
      const cm = Math.round(m);
      return cm >= MIN_CEILING_M && cm <= MAX_CEILING_M
        ? { cause: 'airspace-ceiling', scope: 'start', ceilingM: cm, ceilingDatum: datum }
        : { cause: 'airspace-ceiling', scope: 'start' };
    };
    const detail: UnflyableDetail = blk
      ? blk.kind === 'surface'
        ? { cause: 'airspace-surface', scope: 'start' }
        : 'flightLevel' in blk
          ? blk.flightLevel >= MIN_FLIGHT_LEVEL && blk.flightLevel <= MAX_FLIGHT_LEVEL
            ? { cause: 'airspace-ceiling', scope: 'start', flightLevel: blk.flightLevel }
            : { cause: 'airspace-ceiling', scope: 'start' }
          : boundedCeil(blk.floorM, blk.datum)
      : Number.isFinite(oAirMax)
        ? boundedCeil(oAirMax, 'MSL')
        : { cause: 'airspace-surface', scope: 'start' };
    return reply('hazard', [], undefined, detail);
  }

  const HARD_PRIORITY: Readonly<Record<WeatherHazardCause, number>> = {
    storm: 0, rain: 1, 'low-cloud': 2, gusts: 3, 'wind-aloft': 4, hazard: 5
  };
  type HazAcc = { cause: WeatherHazardCause | null; prio: number; windKmh: number; validTime?: string; direct: boolean };
  const mkAcc = (): HazAcc => ({ cause: null, prio: 99, windKmh: 0, direct: false });
  const accUpdate = (acc: HazAcc, cause: WeatherHazardCause, prio: number, w: number, direct: boolean, validTime?: string) => {
    if (prio < acc.prio) {
      acc.cause = cause; acc.prio = prio; acc.windKmh = w; acc.validTime = validTime; acc.direct = direct;
    } else if (prio === acc.prio) {
      if (w > acc.windKmh) {
        acc.windKmh = w; acc.validTime = validTime; acc.direct = direct;
      } else if (w === acc.windKmh && direct) {
        acc.direct = true; acc.validTime = undefined;
      } else if (!acc.direct && !acc.validTime && validTime) {
        acc.validTime = validTime;
      }
    }
  };
  const pushAcc = (acc: HazAcc, hit: HardHazardClassification, validTime?: string) =>
    accUpdate(acc, hit.cause, HARD_PRIORITY[hit.cause], hit.windKmh ?? 0, validTime === undefined, validTime);
  const mergeAcc = (dst: HazAcc, src: HazAcc) => {
    if (src.cause) accUpdate(dst, src.cause, src.prio, src.windKmh, src.direct, src.validTime);
  };
  const accDetail = (acc: HazAcc, scope: 'start' | 'corridor'): UnflyableDetail => ({
    cause: acc.cause ?? 'hazard',
    scope,
    ...(acc.windKmh > 0 && (acc.cause === 'gusts' || acc.cause === 'wind-aloft') ? { windKmh: acc.windKmh } : {}),
    ...(!acc.direct && acc.validTime ? { validTime: acc.validTime } : {})
  });

  const hasPreferred = options.preferredStartMs != null && Number.isFinite(options.preferredStartMs);
  const trim = dayFrames.length >= CORE_MIN_FRAMES ? Math.floor(dayFrames.length * CORE_TRIM_SHARE) : 0;
  const coreDay = new Set(dayFrames.slice(trim, dayFrames.length - trim));
  const diagnose = (
    framesIn: readonly number[],
    focus?: readonly number[],
    corridorTested = false
  ): { readonly reason: UnflyableReason; readonly detail: UnflyableDetail } => {
    const coreIn = framesIn.filter(f => coreDay.has(f));
    const core = coreIn.length * 2 >= framesIn.length ? coreIn : framesIn;
    const coreSet = new Set(core);
    let oHaz = 0, oUnav = 0, cHaz = 0, cUnav = 0, liftHaz = 0, hasLowTop = false, hasReachableTop = false;
    const oAcc = mkAcc(), cAcc = mkAcc(), liftAcc = mkAcc();
    const selF = hasPreferred ? framesIn[0] : undefined;
    for (const f of framesIn) {
      const fc = f * cells + oCell, inCore = coreSet.has(f);
      const hit = classifyHardHazard(workLattice, fc, polar, true, true);
      if (hit) {
        const vt = selF !== undefined && f !== selF ? frames[f]!.validTime : undefined;
        oHaz++;
        pushAcc(oAcc, hit, vt);
        if (inCore) { cHaz++; pushAcc(cAcc, hit, vt); }
        if (climbMps[fc]! > MIN_THERMAL_MPS && Math.min(ceilingM[fc]!, oAirMax) >= reqAlt) { liftHaz++; pushAcc(liftAcc, hit, vt); }
      } else if (unavailable[fc]) {
        oUnav++;
        if (inCore) cUnav++;
      } else if (Number.isFinite(ceilingM[fc]!)) {
        if (ceilingM[fc]! < reqAlt) hasLowTop = true;
        else hasReachableTop = true;
      }
    }
    if (oHaz > 0 && oHaz + oUnav === framesIn.length) return { reason: 'hazard', detail: accDetail(oAcc, 'start') };
    if (oUnav === framesIn.length) return { reason: 'unavailable', detail: { cause: 'unavailable' } };
    const hasFocus = Boolean(focus?.length);
    if (hasFocus) {
      let nH = 0, nU = 0;
      const nextAcc = mkAcc();
      let nextUnavTime: string | undefined;
      for (const f of focus!) {
        if (f + 1 >= F) continue;
        const nfc = (f + 1) * cells + oCell;
        const nHit = classifyHardHazard(workLattice, nfc, polar, true, true);
        if (nHit) {
          nH++;
          pushAcc(nextAcc, nHit, frames[f + 1]!.validTime);
        } else if (unavailable[nfc] === 1) {
          nU++;
          nextUnavTime ??= frames[f + 1]!.validTime;
        }
      }
      if (nH + nU === focus!.length) {
        return nH > 0
          ? { reason: 'hazard', detail: accDetail(nextAcc, 'start') }
          : { reason: 'unavailable', detail: { cause: 'unavailable', ...(nextUnavTime ? { validTime: nextUnavTime } : {}) } };
      }
    }
    const ringFrames = hasFocus ? focus! : core;
    const r0 = (oCell / C) | 0, c0 = oCell - r0 * C;
    const ringCells: number[] = [];
    for (let dr = -CORRIDOR_RADIUS_CELLS; dr <= CORRIDOR_RADIUS_CELLS; dr++) {
      const nr = r0 + dr;
      if (nr < 0 || nr >= R) continue;
      for (let dc = -CORRIDOR_RADIUS_CELLS; dc <= CORRIDOR_RADIUS_CELLS; dc++) {
        if (!dr && !dc) continue;
        const nc = wrapLongitude ? (((c0 + dc) % C) + C) % C : c0 + dc;
        if (nc < 0 || nc >= C) continue;
        const idx = nr * C + nc;
        if (idx !== oCell && covered[idx] && land[idx]) ringCells.push(idx);
      }
    }
    const ring = ringCells.length;
    let rHaz = 0, rUnav = 0;
    const ringAcc = mkAcc();
    for (const idx of ringCells) {
      let allHaz = true;
      const cellAcc = mkAcc();
      for (const f of ringFrames) {
        const h0 = classifyHardHazard(workLattice, f * cells + idx, polar, true, false);
        if (h0) {
          pushAcc(cellAcc, h0, selF !== undefined && f !== selF ? frames[f]!.validTime : undefined);
          continue;
        }
        const h1 = hasFocus && f + 1 < F ? classifyHardHazard(workLattice, (f + 1) * cells + idx, polar, true, false) : null;
        if (h1) { pushAcc(cellAcc, h1, frames[f + 1]!.validTime); continue; }
        allHaz = false;
        break;
      }
      if (allHaz) {
        rHaz++;
        mergeAcc(ringAcc, cellAcc);
      } else if (ringFrames.every(f => unavailable[f * cells + idx] === 1 || (hasFocus && f + 1 < F && unavailable[(f + 1) * cells + idx] === 1))) {
        rUnav++;
      }
    }
    if (ring > 0 && rHaz + rUnav >= Math.ceil(ring * BLOCKED_SHARE)) {
      return rHaz > 0
        ? { reason: 'hazard', detail: accDetail(ringAcc, 'corridor') }
        : { reason: 'unavailable', detail: { cause: 'unavailable' } };
    }
    const coreShare = (n: number) => (n >= 2 && n * 3 >= core.length) || n * 2 >= core.length;
    if (liftHaz > 0 || (cHaz > 0 && coreShare(cHaz + cUnav))) {
      return { reason: 'hazard', detail: accDetail(liftHaz > 0 ? liftAcc : cAcc, 'start') };
    }
    if (coreShare(cUnav)) return { reason: 'unavailable', detail: { cause: 'unavailable' } };
    if (hasFocus) {
      if (corridorTested && ring > 0 && workLattice.airspace) {
        let rAir = 0, rAirSurface = false;
        for (const idx of ringCells) {
          const gRef = Number.isFinite(workLattice.groundM[idx]!) ? workLattice.groundM[idx]! : crestM[idx]!;
          const cap = workLattice.airspace.maxAltitudeM(workLattice.lats[idx]!, workLattice.lons[idx]!, gRef);
          if (cap < crestM[idx]! + polar.minClearanceM) {
            rAir++;
            if (cap === -Infinity) rAirSurface = true;
          }
        }
        if (rAir >= Math.ceil(ring * BLOCKED_SHARE)) {
          return { reason: 'hazard', detail: { cause: rAirSurface ? 'airspace-surface' : 'airspace-ceiling', scope: 'corridor' } };
        }
      }
      return { reason: 'no-lift', detail: { cause: 'no-route', scope: 'corridor' } };
    }
    return { reason: 'no-lift', detail: { cause: hasLowTop && !hasReachableTop ? 'low-top' : 'no-lift', scope: 'start' } };
  };

  const validStarts = elig.filter(f => {
    const fc = f * cells + oCell;
    return !hardHaz(fc, true) && !unavailable[fc] && climbMps[fc]! > MIN_THERMAL_MPS && Math.min(ceilingM[fc]!, oAirMax) >= reqAlt;
  });
  if (!validStarts.length) {
    const d = diagnose(elig);
    return reply(d.reason, [], undefined, d.detail);
  }

  const launch = prepareLaunch(workLattice, polar, oCell, originTp, dayFrames, originAir);
  const { lastDayF, lastDayMs } = launch;
  const climbableStarts = validStarts.filter(launch.canClimbOut);
  if (!climbableStarts.length) {
    const nonSunset = validStarts.filter(f => f !== lastDayF);
    const d = diagnose(elig, nonSunset.length ? nonSunset : validStarts);
    return reply(d.reason, [], undefined, d.detail);
  }

  const hasWh = Boolean(options.solved && !options.solved.allowWindHazard && windOnlyHazard && hazard.some((h, i) => h && !isHardHazard(workLattice, i, polar, true)));
  const solved = options.solved && !hasWh && !(effCrest < crestM[oCell]!) ? options.solved : solveXcOpenGrid(workLattice, polar, {
    checkpoint: options.checkpoint, onAllocateBytes: options.onAllocateBytes,
    triangleCell: oCell, triangleCellCrestM: effCrest, triangleCellAirMaxM: oAirMax, triangleCellExitMask: safeExitMask, allowWindHazard: true
  });

  const want = options.mode ?? 'auto';
  const trimAir = Math.max(START_MIN_SPEED_MPS, polar.trimSpeedKmh / KPH_PER_MPS);
  const oRow = (oCell / C) | 0, oCol = oCell - oRow * C;
  const oNeighbors: number[] = [];
  let peakOpenM = solved.dayPeakOpenM[oCell]!;
  for (let dr = -1; dr <= 1; dr++) {
    const nr = oRow + dr;
    if (nr < 0 || nr >= R) continue;
    for (let dc = -1; dc <= 1; dc++) {
      const nc = wrapLongitude ? (((oCol + dc) % C) + C) % C : oCol + dc;
      if (nc < 0 || nc >= C) continue;
      const ni = nr * C + nc;
      if (solved.dayPeakOpenM[ni]! > peakOpenM) peakOpenM = solved.dayPeakOpenM[ni]!;
      if (ni !== oCell && covered[ni] && land[ni] && !oNeighbors.includes(ni)) oNeighbors.push(ni);
    }
  }

  options.checkpoint?.();
  const graph = buildCandidateGraph(workLattice, solved, originTp, origLoc, dayFrames, polar, want);
  const evaluator = createChainEvaluator(workLattice, polar, graph, oCell, originGnd, dayFrames, launch);
  const { maxRouteM, simpleQuad } = evaluator;
  const { vertices, triVertexLimit, oarVertexLimit, pairDistM } = graph;
  const V = vertices.length;

  const hasTri = climbableStarts.some(f => solved.triangleM[f * cells + oCell]! > 0);
  type StartMetric = { o: number; c: number; no: number; nc: number; po: number; pc: number; pb: number };
  const metric = new Map<number, StartMetric>();
  for (const f of climbableStarts) {
    const fc = f * cells + oCell, fOff = f * cells;
    const wh0 = Boolean(windOnlyHazard?.[fc]), oPen = wh0 ? OPEN_WIND_FACTOR : 1, cPen = wh0 ? CLOSED_WIND_FACTOR : 1;
    const vEff = Math.max(START_MIN_SPEED_MPS, effectiveXcAirspeedMps(polar, climbMps[fc]!));
    const w0 = Math.hypot(windU[fc]!, windV[fc]!);
    const nfc = (f + 1) * cells + oCell;
    const w1 = f + 1 < F && daylight[nfc] && !unavailable[nfc] ? Math.hypot(windU[nfc]!, windV[nfc]!) : NaN;
    const w = Number.isFinite(w0) ? (Number.isFinite(w1) ? Math.max(w0, 0.5 * (w0 + w1)) : w0) : NaN;
    const cRat = Number.isFinite(w) ? Math.max(0, vEff - w) / (vEff + w) : 0;
    const bRat = Number.isFinite(w) ? vEff / (vEff + w) : 0;
    const oM = solved.openM[fc]!, ceil0 = Math.min(ceilingM[fc]!, oAirMax);
    let nbO = 0, nbC = 0;
    for (const ni of oNeighbors) {
      if (crestM[ni]! + ROUTE_CLEARANCE_M > ceil0) continue;
      const d = solved.openM[fOff + ni]!;
      if (d <= 0) continue;
      const wh = wh0 || Boolean(windOnlyHazard?.[fOff + ni]);
      const dO = d * (wh ? OPEN_WIND_FACTOR : 1), dC = d * (wh ? CLOSED_WIND_FACTOR : 1);
      if (dO > nbO) nbO = dO;
      if (dC > nbC) nbC = dC;
    }
    const clF = Math.min(1, vEff / trimAir);
    const rem = vEff * Math.max(START_MIN_TIME_S, Math.min(START_MAX_TIME_S, (lastDayMs - frames[f]!.validMs) / 1000));
    metric.set(f, {
      o: oM * oPen,
      c: hasTri ? solved.triangleM[fc]! * cPen : oM * cRat * cPen,
      no: nbO * clF,
      nc: nbC * clF * cRat,
      po: rem * oPen,
      pc: rem * cRat * cPen,
      pb: rem * bRat * cPen
    });
  }
  const openRank = [...climbableStarts].sort((a, b) => {
    const ma = metric.get(a)!, mb = metric.get(b)!;
    return mb.o - ma.o || mb.no - ma.no || mb.po - ma.po;
  });
  const closedRank = [...climbableStarts].sort((a, b) => {
    const ma = metric.get(a)!, mb = metric.get(b)!;
    return mb.c - ma.c || mb.nc - ma.nc || mb.pc - ma.pc || mb.pb - ma.pb;
  });
  const wantClosed = want === 'fai' || want === 'flat' || want === 'oar';
  const primaryRank = wantClosed ? closedRank : openRank;
  const activeStarts: number[] = wantClosed ? closedRank.slice(0, MAX_STARTS) : [];
  const addStart = (f: number | undefined) => { if (f !== undefined && activeStarts.length < MAX_STARTS && !activeStarts.includes(f)) activeStarts.push(f); };
  if (!wantClosed) {
    const hasPreferred = options.preferredStartMs != null && Number.isFinite(options.preferredStartMs);
    if (hasPreferred) addStart(climbableStarts[0]);
    if (want === 'auto') { addStart(openRank[0]); addStart(closedRank[0]); }
    else if (!hasPreferred) addStart(openRank[0]);
    if (!hasPreferred) {
      const mTop = metric.get(openRank[0]!)!, key: keyof StartMetric = mTop.o > 0 ? 'o' : mTop.no > 0 ? 'no' : 'po';
      addStart(climbableStarts.find(f => metric.get(f)![key] >= mTop[key] * EARLY_START_SHARE));
    }
    for (const f of openRank) addStart(f);
  }

  let evals = 0, skips = 0;
  const maxEvals = options.maxEvaluations ?? DEFAULT_EVALUATIONS;
  let evalCap = maxEvals;
  const best = new Map<XcRouteMode, FlownRoute>();
  /** Every route that ranked close to the best of its type when it was flown. */
  const pool: FlownRoute[] = [];
  /** Rank a route needs to be worth keeping beside the best of its type. */
  const cutOf = (mode: XcRouteMode) => (best.get(mode)?.rank ?? -1) * ALTERNATIVE_RANK;
  const consider = (chain: readonly number[], f0: number, mode: XcRouteMode, ev = evaluator) => {
    if (evals >= evalCap) return;
    if (chain.length > 2 && chain[0] === 0 && ev.isLeg1Blocked(f0, chain[1]!)) {
      if ((++skips & 255) === 0) options.checkpoint?.();
      return;
    }
    evals++;
    options.checkpoint?.();
    const base = ev.evalChain(chain, f0, mode, 0);
    if (!base) return;
    const wh = ev.windHazardShare(base), dn = ev.dangerShare(base), cut = cutOf(mode);
    if (rankRoute(base, lastDayMs, true, wh, dn) <= cut) return;
    const lateOk = ev.evalChain(chain, f0, mode, LATE_START_MS) !== null, route: SuggestedXcRoute = { ...base, robustLate30m: lateOk };
    const flown = { route, rank: rankRoute(route, lastDayMs, lateOk, wh, dn), f0 };
    if (flown.rank <= cut) return;
    pool.push(flown);
    if (flown.rank > (best.get(mode)?.rank ?? -1)) { best.set(mode, flown); evalCap = maxEvals; }
  };
  /** Whether some turnpoint of either route is `m` metres from the line of the other. */
  const isApart = (a: SuggestedXcRoute, b: SuggestedXcRoute, m: number) =>
    [[a.turnpoints, b.turnpoints], [b.turnpoints, a.turnpoints]].some(([p, q]) => p!.some(x => q!.every((y, i) => !i || offLegM(x, q![i - 1]!, y) >= m)));
  /** The best route of one type and up to `n` more, best first, that each go to a different place. */
  const choices = (mode: XcRouteMode, n: number) => {
    const top = best.get(mode)!, kept = [top], apartM = top.route.distanceKm * 1000 * ALTERNATIVE_APART;
    for (const flown of pool.filter(p => p.route.mode === mode && p.rank > cutOf(mode)).sort((a, b) => b.rank - a.rank)) {
      if (kept.length > n) break;
      if (kept.every(k => isApart(k.route, flown.route, apartM))) kept.push(flown);
    }
    return kept;
  };

  const wantOpen = want === 'auto' || want === 'open';
  const wantOar = want === 'auto' || want === 'oar';
  const wantTri = want === 'auto' || want === 'fai' || want === 'flat';
  const evalDirect = (starts: readonly number[]) => {
    if (!wantOpen && !wantOar) return;
    for (let u = 1; u < V && evals < evalCap; u++) {
      const dM = pairDistM[u]!;
      for (const f0 of starts) {
        if (wantOar && u < oarVertexLimit && dM * 2 <= maxRouteM) consider([0, u, 0], f0, 'oar');
        if (wantOpen && dM <= maxRouteM) consider([0, u], f0, 'open');
      }
    }
  };
  evalDirect(activeStarts);
  const remStarts = primaryRank.filter(f => !activeStarts.includes(f));
  if (!best.size && remStarts.length) evalCap = Math.min(maxEvals, Math.max(evals + 1, Math.floor(maxEvals * FALLBACK_SHARE)));

  const maxTriV = wantTri ? Math.min(V, triVertexLimit) : 0;
  const pairLim = wantOpen ? V : maxTriV;
  const minOpenM = minScoredMForRank(cutOf('open'), XC_MULTIPLIERS.open);
  const maxClosedM = Math.min(maxRouteM, Math.max(MIN_CLOSED_SEARCH_M, peakOpenM * CLOSED_REACH_FACTOR));
  const openPairs: { mid: number; far: number; distM: number }[] = [];
  const triCands: { chains: readonly (readonly number[])[]; perimM: number; mult: number; mode: 'fai' | 'flat' }[] = [];
  const baselines: { a: number; c: number; dBase: number; flownBase: number; score: number }[] = [];
  for (let u = 1; u < pairLim; u++) {
    const au = vertices[u]!, du = pairDistM[u]!;
    if (du > maxRouteM) continue;
    for (let v = u + 1; v < pairLim; v++) {
      const av = vertices[v]!, dv = pairDistM[v]!;
      if (dv > maxRouteM) continue;
      const dAz = turnDeg(au, av);
      if (wantOpen) {
        const mid = du < dv ? u : v, far = du < dv ? v : u;
        if (keepsGoing(vertices[mid]!, vertices[far]!)) {
          const distM = pairDistM[mid]! + pairDistM[mid * V + far]!;
          if (distM > minOpenM && distM <= maxRouteM) openPairs.push({ mid, far, distM });
        }
      }
      if (v >= maxTriV) continue;
      const d3 = pairDistM[u * V + v]!;
      if (isWide(dAz)) {
        const perimM = du + dv + d3;
        if (perimM <= maxRouteM) {
          const minSh = Math.min(du, dv, d3) / perimM;
          if (minSh >= FLAT_MIN_LEG_SHARE && !(minSh >= FAI_SCORE_MIN_LEG_SHARE && minSh < FAI_MIN_LEG_SHARE)) {
            const tMode = minSh >= FAI_MIN_LEG_SHARE ? 'fai' : 'flat';
            if (want === 'auto' || want === tMode) {
              triCands.push({ chains: [[0, u, v, 0], [0, v, u, 0]], perimM, mult: XC_MULTIPLIERS[tMode], mode: tMode });
            }
          }
        }
      }
      if (dAz > MIN_BASE_ANGLE_DEG && du >= MIN_LEG_M && dv >= MIN_LEG_M && d3 >= MIN_TASK_M && d3 <= maxClosedM * MAX_BASE_SHARE && du + dv <= MAX_BASE_DETOUR * d3) {
        baselines.push({ a: u, c: v, dBase: d3, flownBase: du + dv, score: au.score + av.score });
      }
    }
  }

  openPairs.sort((a, b) => b.distM - a.distM);
  /** Candidates the current starts have flown. A second pass with a lower `share` of the best rank takes the rest. */
  const tried = new Set<object>();
  const evalOpenPairs = (starts: readonly number[], share = 1) => {
    for (const pair of openPairs) {
      if (evals >= evalCap) break;
      const { mid, far, distM } = pair, cut = share * (best.get('open')?.rank ?? -1);
      if (cut > 0 && rankUpperBound(distM, XC_MULTIPLIERS.open) <= cut) break;
      if (tried.has(pair)) continue;
      tried.add(pair);
      for (const f0 of starts) consider([0, mid, far], f0, 'open');
    }
  };
  evalOpenPairs(activeStarts);

  if (baselines.length) {
    const maxB = Math.max(MIN_BASE_SEARCH_M, maxClosedM * MAX_BASE_SHARE), bands: (typeof baselines)[] = Array.from({ length: BASE_BANDS }, () => []);
    for (const bl of baselines) bands[Math.min(BASE_BANDS - 1, Math.floor((bl.dBase / maxB) * BASE_BANDS))]!.push(bl);
    const keptBase = bands.flatMap(band => band.sort((x, y) => y.score - x.score).slice(0, BASES_PER_BAND));
    type BaseCand = { chains: (readonly number[])[]; perimM: number; mult: number; q: number };
    for (const { a, c, dBase, flownBase } of keptBase) {
      const d0a = pairDistM[a]!, d0c = pairDistM[c]!, subBasePts = closedSubTriPts(d0a, dBase, d0c);
      let fai1: BaseCand | null = null;
      let fai2: BaseCand | null = null;
      let flat1: BaseCand | null = null;
      for (let b = 1; b < maxTriV; b++) {
        if (b === a || b === c) continue;
        const dab = pairDistM[a * V + b]!, dbc = pairDistM[b * V + c]!;
        if (flownBase + dab + dbc > maxClosedM) continue;
        const perimM = dBase + dab + dbc, minSh = Math.min(dBase, dab, dbc) / perimM;
        if (minSh < FLAT_MIN_LEG_SHARE || (minSh >= FAI_SCORE_MIN_LEG_SHARE && minSh < FAI_MIN_LEG_SHARE)) continue;
        const isFai = minSh >= FAI_MIN_LEG_SHARE, tMode = isFai ? 'fai' : 'flat';
        if (want !== 'auto' && want !== tMode) continue;
        const mult = XC_MULTIPLIERS[tMode], d0b = pairDistM[b]!;
        if (Math.max(subBasePts, closedSubTriPts(d0a, dab, d0b), closedSubTriPts(d0b, dbc, d0c)) >= perimM * mult - SCORE_EPSILON_M) continue;
        const chains: (readonly number[])[] = [];
        if (simpleQuad(a, b, c)) chains.push([0, a, b, c, 0]);
        if (simpleQuad(c, b, a)) chains.push([0, c, b, a, 0]);
        if (!chains.length) continue;
        const cand = { chains, perimM, mult, q: perimM * (TURN_BASE + TURN_WEIGHT * Math.min(MAX_TURN_SCORE, vertices[b]!.score)) };
        if (isFai) {
          if (!fai1 || cand.q > fai1.q) { fai2 = fai1; fai1 = cand; }
          else if (!fai2 || cand.q > fai2.q) fai2 = cand;
        } else if (!flat1 || cand.q > flat1.q) {
          flat1 = cand;
        }
      }
      if (fai1) triCands.push({ ...fai1, mode: 'fai' });
      if (fai2) triCands.push({ ...fai2, mode: 'fai' });
      if (flat1) triCands.push({ ...flat1, mode: 'flat' });
    }
  }

  triCands.sort((a, b) => b.perimM * b.mult - a.perimM * a.mult);
  const evalTriCands = (starts: readonly number[], share = 1) => {
    for (const cand of triCands) {
      if (evals >= evalCap) break;
      const { chains, perimM, mult, mode: tMode } = cand, upper = rankUpperBound(perimM, mult);
      const cut = share * (best.get(tMode)?.rank ?? -1);
      if (cut > 0 && upper <= cut) {
        if (want !== 'auto') break;
        const otherCut = share * (best.get(tMode === 'fai' ? 'flat' : 'fai')?.rank ?? -1);
        if (otherCut > 0 && upper <= otherCut) break;
        continue;
      }
      if (tried.has(cand)) continue;
      tried.add(cand);
      for (const f0 of starts) for (const ch of chains) consider(ch, f0, tMode);
    }
  };
  evalTriCands(activeStarts);

  let starts = activeStarts;
  if (!best.size && evals < maxEvals) {
    for (let i = 0; i < remStarts.length && evals < maxEvals; i++) {
      evalCap = Math.min(maxEvals, evals + Math.max(MIN_RETRY_EVALUATIONS, Math.floor((maxEvals - evals) / (remStarts.length - i))));
      starts = [remStarts[i]!];
      tried.clear();
      evalDirect(starts);
      evalOpenPairs(starts);
      evalTriCands(starts);
      if (best.size) break;
    }
  }
  if (wantClosed && best.size) {
    tried.clear();
    evalDirect(remStarts);
    evalTriCands(remStarts);
    starts = closedRank;
  }

  /** The flyable turnpoints at and around a place. */
  const around = (p: { readonly lat: number; readonly lon: number }, stepM: number) => {
    const found = new Map<string, CandidateVertex>();
    for (const { lat, lon } of [p, ...PROBE_BEARINGS_DEG.map(b => destinationPoint(p, b, stepM))]) {
      const v = graph.vertexAt(lat, lon);
      if (v) found.set(`${v.tp.lat},${v.tp.lon}`, v);
    }
    return [...found.values()];
  };
  const evaluatorOf = (local: readonly CandidateVertex[]) =>
    createChainEvaluator(workLattice, polar, { vertices: local, ...linkVertices(local, 'open') }, oCell, originGnd, dayFrames, launch);
  /** Fly an open route with its middle and end moved to the places around them. */
  const moveOpen = ({ route, f0 }: FlownRoute, share: number) => {
    const tps = route.turnpoints, far = tps.at(-1)!, mid = tps.length > 2 ? tps[1]! : destinationPoint(originTp, bearingDeg(originTp, far), distanceM(originTp, far) / 2);
    const stepM = share * (distanceM(originTp, mid) + distanceM(mid, far));
    const mids = around(mid, stepM), local = [vertices[0]!, ...mids, ...around(far, stepM)], ev = evaluatorOf(local);
    for (let v = 1 + mids.length; v < local.length; v++) {
      consider([0, v], f0, 'open', ev);
      for (let u = 1; u <= mids.length; u++) if (keepsGoing(local[u]!, local[v]!)) consider([0, u, v], f0, 'open', ev);
    }
  };
  /** Fly a closed route with one turnpoint at a time moved to the places around it. */
  const moveClosed = ({ route, f0 }: FlownRoute, share: number) => {
    const turns = route.turnpoints.slice(1, -1), stepM = share * route.distanceKm * 1000 / (turns.length + 1);
    const near = turns.map(turn => around(turn, stepM)), local = [vertices[0]!], own: number[] = [];
    for (const places of near) { own.push(local.length); local.push(...places); }
    if (near.some(places => !places.length)) return;
    const ev = evaluatorOf(local);
    near.forEach((places, i) => {
      for (let k = 1; k < places.length; k++) {
        const moved = own.with(i, own[i]! + k);
        if (moved.length !== 2 || isWide(turnDeg(local[moved[0]!]!, local[moved[1]!]!))) consider([0, ...moved, 0], f0, route.mode, ev);
      }
    });
  };
  /** Move the turnpoints of the best routes of a type off the candidate rings while that ranks higher. */
  const refine = (mode: XcRouteMode) => {
    for (let at of choices(mode, REFINE_SEEDS - 1)) {
      for (let share = REFINE_FIRST, moves = 0; share >= REFINE_LAST && moves < REFINE_MOVES; moves++) {
        const from = pool.length, was = at;
        (mode === 'open' ? moveOpen : moveClosed)(at, share);
        for (const flown of pool.slice(from)) if (flown.rank > at.rank) at = flown;
        if (at === was) share /= 2;
      }
    }
  };
  // The routes near the best take what the search for the best leaves of the budget, less a share for moving turnpoints.
  if (best.size) {
    evalCap = Math.max(evals, maxEvals - REFINE_EVALS);
    evalOpenPairs(starts, ALTERNATIVE_RANK);
    evalTriCands(starts, ALTERNATIVE_RANK);
    evalCap = maxEvals;
  }
  for (const mode of best.keys()) refine(mode);

  const byRank = (list: Iterable<FlownRoute>) => [...list].sort((a, b) => b.rank - a.rank).map(entry => entry.route);
  const routes = byRank(best.values());
  if (routes.length) return reply(null, routes, best, undefined, byRank([...best.keys()].flatMap(mode => choices(mode, MAX_ALTERNATIVES).slice(1))));
  const d = diagnose(elig, climbableStarts, true);
  return reply(d.reason, routes, best, d.detail);
}
