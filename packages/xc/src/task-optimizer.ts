/** Multi-mode (`fai`, `flat`, `oar`, `open`) XC task optimizer over `buildCandidateGraph` and `createChainEvaluator`. */
import { bearingDeg, normalizeLon } from '@av/contracts/geometry';
import type { XcPolarId } from '@av/contracts/layers';
import {
  FAI_MIN_LEG_SHARE, FAI_SCORE_MIN_LEG_SHARE, FLAT_MIN_LEG_SHARE, XC_MULTIPLIERS,
  type RouteEstimateResponse, type SuggestedXcRoute, type UnflyableReason, type XcQueryMode, type XcRouteMode
} from '@av/contracts/xc-route';
import { buildCandidateGraph } from './candidate-graph.ts';
import { isHardHazard, solveXcOpenGrid, type SolveXcGridOptions, type SolvedXcFields } from './grid-solver.ts';
import { locateLatticePoint, type XcLattice } from './lattice.ts';
import { closedSubTriPts, createChainEvaluator, resolveOriginAir } from './leg-evaluator.ts';
import { effectiveXcAirspeedMps, resolveXcPolar } from './polar.ts';

const round5 = (v: number) => Math.round(v * 1e5) / 1e5;

interface SuggestXcOptions extends Pick<SolveXcGridOptions, 'checkpoint' | 'onAllocateBytes'> {
  readonly mode?: XcQueryMode;
  readonly polar?: XcPolarId;
  readonly speedKmh?: number;
  readonly preferredStartMs?: number | null;
  readonly solved?: SolvedXcFields;
  readonly maxEvaluations?: number;
}

function rankRoute(r: SuggestedXcRoute, lastDaylightMs: number, robust = r.robustLate30m, windHazShare = 0, dangerShare = 0): number {
  const dangerFactor = r.dangerAirspace ? 0.85 - 0.15 * dangerShare : 1;
  const base = r.xcPoints * Math.min(1.15, Math.max(0.75, r.cruxClearanceM / 600)) * (robust ? 1.07 : 0.93) * (1 - 0.20 * windHazShare) * dangerFactor;
  const bufferHrs = Math.max(0, (lastDaylightMs - Date.parse(r.arrivalTime)) / 3_600_000);
  return base + Math.min(0.02, bufferHrs * 0.002);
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
  const { gnd: originGnd, lGnd, airMax: oAirMax, minClr, effCrest } = resolveOriginAir(
    lattice, polar, oCell, oLat, oLon, origin.groundM
  );
  const originTp = { lat: oLat, lon: oLon, ...(origin.name ? { name: origin.name } : {}), groundM: originGnd };
  const reqAlt = Math.max(lGnd + 250, effCrest + minClr);

  const reply = (reason: UnflyableReason | null, routes: SuggestedXcRoute[] = [], best?: Map<XcRouteMode, SuggestedXcRoute>): RouteEstimateResponse => {
    const openR = best?.get('open'), topR = routes[0];
    return {
      version: 1, model: lattice.model, buildId: lattice.buildId,
      origin: originTp,
      localSolarDate: lattice.localSolarDate,
      ...(polar.id !== 'custom' ? { polar: polar.id } : {}),
      trimSpeedKmh: Math.round(polar.trimSpeedKmh * 10) / 10,
      summary: {
        maxOpenKm: openR?.distanceKm ?? 0,
        maxFaiTriangleKm: best?.get('fai')?.distanceKm ?? 0,
        maxFlatTriangleKm: best?.get('flat')?.distanceKm ?? 0,
        maxOutAndReturnKm: best?.get('oar')?.distanceKm ?? 0,
        recommendedMode: topR?.mode ?? null,
        bestStartFrame: topR?.startFrame ?? null,
        bestBearingDeg: openR && openR.turnpoints.length >= 2 ? Math.round(bearingDeg(openR.turnpoints[0]!, openR.turnpoints.at(-1)!)) % 360 : null,
        unflyableReason: reason
      },
      routes
    };
  };

  if (!F) return reply('no-daylight');
  if (origLoc.clipped || !covered[oCell]) return reply('outside-domain');
  let workLattice = lattice;
  if (!land[oCell]) {
    const gIn = origin.groundM;
    if (gIn != null && gIn >= -0.6 && gIn <= 1) return reply('outside-domain');
    let coastalOk = Number.isFinite(crestM[oCell]!) && crestM[oCell]! > 0.5;
    if (!coastalOk && gIn != null && (gIn > 1 || gIn < -0.6)) {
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
    if (!coastalOk) return reply('outside-domain');
    const coastalLand = land.slice();
    coastalLand[oCell] = 1;
    workLattice = { ...lattice, land: coastalLand };
  }

  const dayFrames: number[] = [];
  for (let f = 0; f < F; f++) if (daylight[f * cells + oCell]) dayFrames.push(f);
  if (!dayFrames.length) return reply('no-daylight');

  let minF = 0;
  if (options.preferredStartMs != null && Number.isFinite(options.preferredStartMs)) {
    minF = F;
    for (let i = 0; i < F; i++) if (frames[i]!.validMs >= options.preferredStartMs) { minF = i; break; }
  }
  const elig = dayFrames.filter(f => f >= minF);
  if (!elig.length) return reply('no-daylight');
  if (oAirMax < reqAlt) return reply('hazard');

  const trim = dayFrames.length >= 6 ? Math.floor(dayFrames.length * 0.2) : 0;
  const coreDay = new Set(dayFrames.slice(trim, dayFrames.length - trim));
  const diagnose = (framesIn: readonly number[], focus?: readonly number[]): UnflyableReason => {
    const coreIn = framesIn.filter(f => coreDay.has(f));
    const core = coreIn.length * 2 >= framesIn.length ? coreIn : framesIn;
    const coreSet = new Set(core);
    let oHaz = 0, oUnav = 0, cHaz = 0, cUnav = 0, liftHaz = 0;
    for (const f of framesIn) {
      const fc = f * cells + oCell, inCore = coreSet.has(f);
      if (hardHaz(fc, true)) {
        oHaz++;
        if (inCore) cHaz++;
        if (climbMps[fc]! > 0.15 && Math.min(ceilingM[fc]!, oAirMax) >= reqAlt) liftHaz++;
      } else if (unavailable[fc]) {
        oUnav++;
        if (inCore) cUnav++;
      }
    }
    if (oHaz > 0 && oHaz + oUnav === framesIn.length) return 'hazard';
    if (oUnav === framesIn.length) return 'unavailable';
    const hasFocus = Boolean(focus?.length);
    if (hasFocus) {
      if (focus!.every(f => f + 1 < F && hardHaz((f + 1) * cells + oCell, true))) return 'hazard';
      if (focus!.every(f => f + 1 < F && unavailable[(f + 1) * cells + oCell] === 1)) return 'unavailable';
    }
    const ringFrames = hasFocus ? focus! : core;
    const r0 = (oCell / C) | 0, c0 = oCell - r0 * C;
    let ring = 0, rHaz = 0, rUnav = 0;
    for (let dr = -2; dr <= 2; dr++) {
      const nr = r0 + dr;
      if (nr < 0 || nr >= R) continue;
      for (let dc = -2; dc <= 2; dc++) {
        if (!dr && !dc) continue;
        const nc = wrapLongitude ? (((c0 + dc) % C) + C) % C : c0 + dc;
        if (nc < 0 || nc >= C) continue;
        const idx = nr * C + nc;
        if (idx === oCell || !covered[idx] || !land[idx]) continue;
        ring++;
        if (ringFrames.every(f => hardHaz(f * cells + idx) || (hasFocus && f + 1 < F && hardHaz((f + 1) * cells + idx)))) rHaz++;
        else if (ringFrames.every(f => unavailable[f * cells + idx] === 1 || (hasFocus && f + 1 < F && unavailable[(f + 1) * cells + idx] === 1))) rUnav++;
      }
    }
    if (ring > 0 && rHaz + rUnav >= Math.ceil(ring * 0.6)) return rHaz > 0 ? 'hazard' : 'unavailable';
    const coreShare = (n: number) => (n >= 2 && n * 3 >= core.length) || n * 2 >= core.length;
    if (liftHaz > 0 || (cHaz > 0 && coreShare(cHaz + cUnav))) return 'hazard';
    if (coreShare(cUnav)) return 'unavailable';
    return 'no-lift';
  };

  const validStarts = elig.filter(f => {
    const fc = f * cells + oCell;
    return !hardHaz(fc, true) && !unavailable[fc] && climbMps[fc]! > 0.15 && Math.min(ceilingM[fc]!, oAirMax) >= reqAlt;
  });
  if (!validStarts.length) return reply(diagnose(elig));

  const hasWh = Boolean(options.solved && !options.solved.allowWindHazard && windOnlyHazard && hazard.some((h, i) => h && !isHardHazard(workLattice, i, polar, true)));
  const solved = options.solved && !hasWh ? options.solved : solveXcOpenGrid(workLattice, polar, {
    checkpoint: options.checkpoint, onAllocateBytes: options.onAllocateBytes,
    triangleCell: oCell, triangleCellCrestM: effCrest, triangleCellAirMaxM: oAirMax, allowWindHazard: true
  });

  const want = options.mode ?? 'auto';
  const openScore = (f: number) => solved.openM[f * cells + oCell]! * (windOnlyHazard?.[f * cells + oCell] ? 0.88 : 1);
  const hasTri = validStarts.some(f => solved.triangleM[f * cells + oCell]! > 0);
  const closedScore = (f: number): number => {
    const fc = f * cells + oCell, pen = windOnlyHazard?.[fc] ? 0.7 : 1;
    if (hasTri) return solved.triangleM[fc]! * pen;
    const vEff = Math.max(1.5, effectiveXcAirspeedMps(polar, climbMps[fc]!)), w0 = Math.hypot(windU[fc]!, windV[fc]!);
    if (!Number.isFinite(w0)) return 0;
    const nfc = (f + 1) * cells + oCell;
    const w1 = f + 1 < F && daylight[nfc] && !unavailable[nfc] ? Math.hypot(windU[nfc]!, windV[nfc]!) : NaN;
    const w = Number.isFinite(w1) ? Math.max(w0, 0.5 * (w0 + w1)) : w0;
    return solved.openM[fc]! * (Math.max(0, vEff - w) / (vEff + w)) * pen;
  };
  const openRank = [...validStarts].sort((a, b) => openScore(b) - openScore(a));
  const closedRank = [...validStarts].sort((a, b) => closedScore(b) - closedScore(a));
  const activeStarts: number[] = [validStarts[0]!];
  const addStart = (f: number | undefined) => { if (f !== undefined && activeStarts.length < 3 && !activeStarts.includes(f)) activeStarts.push(f); };
  if (want === 'auto') { addStart(openRank[0]); addStart(closedRank[0]); }
  for (const f of want === 'fai' || want === 'flat' || want === 'oar' ? closedRank : openRank) addStart(f);

  const lastDayMs = frames[dayFrames.at(-1)!]!.validMs;
  options.checkpoint?.();
  const graph = buildCandidateGraph(workLattice, solved, originTp, origLoc, dayFrames, polar);
  const { maxRouteM, evalChain, simpleQuad, windHazardShare, dangerShare } = createChainEvaluator(workLattice, polar, graph, oCell, originGnd, dayFrames);
  const { vertices, triVertexLimit, oarVertexLimit, pairDistM } = graph;
  const V = vertices.length;

  let evals = 0;
  const maxEvals = options.maxEvaluations ?? 36_000;
  const best = new Map<XcRouteMode, SuggestedXcRoute>(), bestRank = new Map<XcRouteMode, number>(), bestWh = new Map<XcRouteMode, number>(), bestDn = new Map<XcRouteMode, number>();
  const consider = (chain: readonly number[], f0: number, mode: XcRouteMode) => {
    if (evals >= maxEvals) return;
    evals++;
    options.checkpoint?.();
    const base = evalChain(chain, f0, mode, 0);
    if (!base) return;
    const wh = windHazardShare(base), dn = dangerShare(base), cur = bestRank.get(mode) ?? -1;
    if (rankRoute(base, lastDayMs, true, wh, dn) <= cur) return;
    const lateOk = evalChain(chain, f0, mode, 1_800_000) !== null;
    const verified: SuggestedXcRoute = { ...base, robustLate30m: lateOk };
    const vr = rankRoute(verified, lastDayMs, lateOk, wh, dn);
    if (vr > cur) { bestRank.set(mode, vr); bestWh.set(mode, wh); bestDn.set(mode, dn); best.set(mode, verified); }
  };

  const wantOpen = want === 'auto' || want === 'open';
  const wantTri = want === 'auto' || want === 'fai' || want === 'flat';
  for (let u = 1; u < V && evals < maxEvals; u++) {
    const dM = pairDistM[u]!;
    for (const f0 of activeStarts) {
      if ((want === 'auto' || want === 'oar') && u < oarVertexLimit && dM * 2 <= maxRouteM) consider([0, u, 0], f0, 'oar');
      if (wantOpen && dM <= maxRouteM) consider([0, u], f0, 'open');
    }
  }

  const maxTriV = Math.min(V, triVertexLimit);
  const pairLim = wantOpen ? V : maxTriV;
  const openCut = bestRank.get('open') ?? -1;
  const minOpenM = openCut > 0 ? ((openCut - 0.1) / (XC_MULTIPLIERS.open * 1.2305)) * 1000 : 0;
  const oRow = (oCell / C) | 0, oCol = oCell - oRow * C;
  let peakOpenM = solved.dayPeakOpenM[oCell]!;
  for (let dr = -1; dr <= 1; dr++) {
    const nr = oRow + dr;
    if (nr < 0 || nr >= R) continue;
    for (let dc = -1; dc <= 1; dc++) {
      const nc = wrapLongitude ? (((oCol + dc) % C) + C) % C : oCol + dc;
      if (nc >= 0 && nc < C && solved.dayPeakOpenM[nr * C + nc]! > peakOpenM) peakOpenM = solved.dayPeakOpenM[nr * C + nc]!;
    }
  }
  const maxClosedM = Math.min(maxRouteM, Math.max(60_000, peakOpenM * 3.1));
  const openPairs: { mid: number; far: number; distM: number }[] = [];
  const triCands: { chains: readonly (readonly number[])[]; perimM: number; mult: number; mode: 'fai' | 'flat' }[] = [];
  const baselines: { a: number; c: number; dBase: number; flownBase: number; score: number }[] = [];
  for (let u = 1; u < pairLim; u++) {
    const au = vertices[u]!, du = pairDistM[u]!;
    if (du > maxRouteM) continue;
    for (let v = u + 1; v < pairLim; v++) {
      const av = vertices[v]!, dv = pairDistM[v]!;
      if (dv > maxRouteM) continue;
      let dAz = Math.abs(au.azDeg - av.azDeg);
      if (dAz > 180) dAz = 360 - dAz;
      if (wantOpen && dAz <= 55) {
        const mid = du < dv ? u : v, far = du < dv ? v : u, midD = du < dv ? du : dv;
        if (pairDistM[far]! > midD * 1.25) {
          const distM = midD + pairDistM[mid * V + far]!;
          if (distM > minOpenM && distM <= maxRouteM) openPairs.push({ mid, far, distM });
        }
      }
      if (!wantTri || u >= maxTriV || v >= maxTriV) continue;
      const d3 = pairDistM[u * V + v]!;
      if (dAz >= 22 && dAz <= 172) {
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
      if (dAz > 148 && du >= 2500 && dv >= 2500 && d3 >= 5000 && d3 <= maxClosedM * 0.52 && du + dv <= 1.05 * d3) {
        baselines.push({ a: u, c: v, dBase: d3, flownBase: du + dv, score: au.score + av.score });
      }
    }
  }

  openPairs.sort((a, b) => b.distM - a.distM);
  for (const { mid, far, distM } of openPairs) {
    if (evals >= maxEvals) break;
    const cut = bestRank.get('open') ?? -1;
    if (cut > 0 && (distM / 1000) * XC_MULTIPLIERS.open * 1.2305 + 0.1 <= cut) break;
    for (const f0 of activeStarts) consider([0, mid, far], f0, 'open');
  }

  if (baselines.length) {
    const maxB = Math.max(10_000, maxClosedM * 0.52), bands: (typeof baselines)[] = Array.from({ length: 6 }, () => []);
    for (const bl of baselines) bands[Math.min(5, Math.floor((bl.dBase / maxB) * 6))]!.push(bl);
    const keptBase = bands.flatMap(band => band.sort((x, y) => y.score - x.score).slice(0, 5));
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
        if (Math.max(subBasePts, closedSubTriPts(d0a, dab, d0b), closedSubTriPts(d0b, dbc, d0c)) >= perimM * mult - 1e-3) continue;
        const chains: (readonly number[])[] = [];
        if (simpleQuad(a, b, c)) chains.push([0, a, b, c, 0]);
        if (simpleQuad(c, b, a)) chains.push([0, c, b, a, 0]);
        if (!chains.length) continue;
        const cand = { chains, perimM, mult, q: perimM * (0.75 + 0.015 * Math.min(20, vertices[b]!.score)) };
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
  for (const { chains, perimM, mult, mode: tMode } of triCands) {
    if (evals >= maxEvals) break;
    const upper = (perimM / 1000) * mult * 1.2305 + 0.1;
    const cut = bestRank.get(tMode) ?? -1;
    if (cut > 0 && upper <= cut) {
      if (want !== 'auto') break;
      const otherCut = bestRank.get(tMode === 'fai' ? 'flat' : 'fai') ?? -1;
      if (otherCut > 0 && upper <= otherCut) break;
      continue;
    }
    for (const f0 of activeStarts) for (const ch of chains) consider(ch, f0, tMode);
  }

  const routes = [...best.values()].sort((a, b) =>
    rankRoute(b, lastDayMs, b.robustLate30m, bestWh.get(b.mode) ?? 0, bestDn.get(b.mode) ?? 0)
    - rankRoute(a, lastDayMs, a.robustLate30m, bestWh.get(a.mode) ?? 0, bestDn.get(a.mode) ?? 0)
  );
  return reply(routes.length ? null : diagnose(elig, validStarts), routes, best);
}
