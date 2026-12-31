/** Land turnpoints by ring and sector, radial probes and directed legs for the requested mode. */
import { bearingDeg, destinationPoint, distanceM, lonNear } from '@av/contracts/geometry';
import { MAX_SUGGESTED_ROUTE_M, type XcQueryMode, type XcTurnpoint } from '@av/contracts/xc-route';
import { isHardHazard, type SolvedXcFields } from './grid-solver.ts';
import { locateLatticePoint, WIDE_CELL_M, wrapDx, type LatticeLocation, type XcLattice } from './lattice.ts';
import { DANGER_FACTOR, MIN_CRUISE_CLIMB_MPS, PROBE_BEARINGS_DEG } from './flight.ts';
import { wingFromSpeedKmh, type XcWingPolar } from './polar.ts';

const RAD = Math.PI / 180;
const round5 = (v: number) => Math.round(v * 1e5) / 1e5;

export interface CandidateVertex {
  readonly tp: XcTurnpoint;
  readonly fx: number;
  readonly fy: number;
  readonly clipped: boolean;
  readonly distM: number;
  readonly azDeg: number;
  readonly score: number;
}

export interface CandidateGraph {
  readonly vertices: readonly CandidateVertex[];
  readonly triVertexLimit: number;
  readonly oarVertexLimit: number;
  readonly pairDistM: Float64Array;
  readonly pairUx: Float32Array;
  readonly pairUy: Float32Array;
}

/** Lengths and directions of every leg between `vertices`. The first is the launch. */
export function linkVertices(vertices: readonly CandidateVertex[], mode: XcQueryMode): Pick<CandidateGraph, 'pairDistM' | 'pairUx' | 'pairUy'> {
  const V = vertices.length, pairDistM = new Float64Array(V * V), pairUx = new Float32Array(V * V), pairUy = new Float32Array(V * V);
  for (let u = 0; u < V; u++) {
    const vu = vertices[u]!.tp, end = mode === 'oar' && u !== 0 ? 1 : V;
    for (let v = 0; v < end; v++) {
      if (u === v) continue;
      const idx = u * V + v, vv = vertices[v]!.tp, rad = bearingDeg(vu, vv) * RAD;
      pairDistM[idx] = distanceM(vu, vv); pairUx[idx] = Math.sin(rad); pairUy[idx] = Math.cos(rad);
    }
  }
  return { pairDistM, pairUx, pairUy };
}

// Candidate scores weight later lift, working height and clear corridors before exact leg evaluation.
const MIN_ENERGY = 0.15, MIN_HEIGHT_FACTOR = 0.4, MAX_HEIGHT_FACTOR = 1.4, REFERENCE_HEIGHT_M = 800;
const WIND_FACTOR = 0.85, LATE_FACTOR = 1.25;
const MIN_DANGER_CEILING_M = 150, DANGER_CHECK_M = 200;
const MIN_TURN_M = 3500, MIN_TRI_PROBE_M = 5000, MIN_OPEN_PROBE_M = 6000;
// Candidate search tuning (#1580, #1605). Expand the sampled reach, then prefer turns near each ring centre.
const MIN_DOMAIN_M = 20_000, OPEN_ROUTE_SHARE = 0.96, OPEN_DOMAIN_FACTOR = 1.08;
const REACH_FACTOR = 1.15, TRI_DOMAIN_FACTOR = 1.03, AXIS_REACH_FACTOR = 1.02;
const RING_CENTRE_WEIGHT = 1.2, RING_EDGE_PENALTY = 0.35, MIN_HALF_WIDTH = 0.03;
const PREFERRED_RING = 4, RING_PENALTY = 0.18, RING_DISTANCE_SCALE = 5;
const MIN_REACH_M = 24_000, MIN_TRI_SCALE_M = 28_000;
const RING_EDGES = [0.14, 0.23, 0.32, 0.41, 0.50, 0.59, 0.68, 0.78, 0.89, 1.0] as const;
/** Rings past the farthest turnpoint of a closed route, for open routes only. */
const OPEN_RING_EDGES = [1.25, 1.5, 1.75, 2.05] as const;
/** Rings from there to the reach, on a day that goes much farther. */
const FAR_RINGS = 2, MIN_FAR_SPAN = 0.2;
/** The outer ring for triangles in a wide window, as hours at trim speed. Its open reach would push the rings too far apart. */
const TRI_TURN_HOURS = 3;
const SECTORS = 12, INNER_RING_SHARE = 0.04;
const COARSE_GRID_M = 12_000, CHECK_NEIGHBOR_CELLS = 0.15, MIN_PROBE_TURN_M = 4000;
const MAX_RING_PICKS = 96, MAX_COARSE_PICKS = 76, MAX_AXIS_PICKS = 124, MAX_OPEN_PICKS = 188;
const AXIS_PROBES = [0.30, 0.35, 0.42, 0.50, 0.58, 0.68, 0.78, 0.90] as const;
const OPEN_PROBES = [0.55, 0.72, 0.86, 0.96, 1.05] as const;
const OPEN_OFFSETS_DEG = [0, -18, 18, -36, 36] as const;

export function buildCandidateGraph(
  L: XcLattice, solved: SolvedXcFields, originTp: XcTurnpoint, origLoc: LatticeLocation, dayF: readonly number[],
  polar: XcWingPolar = wingFromSpeedKmh(), mode: XcQueryMode = 'auto'
): CandidateGraph & { readonly vertexAt: (lat: number, lon: number) => CandidateVertex | null } {
  const C = L.columns, R = L.rows, wrap = L.wrapLongitude, clip = L.windowClipped;
  const { dxM, dyM, covered: cov, land, hazard: haz, unavailable: unav, climbMps: clM, ceilingM: ceilM, crestM: crM, groundM: gM, lats, lons, airspace: air } = L;
  const cells = C * R, minClr = polar.minClearanceM, oRow = (origLoc.cell / C) | 0, oCol = origLoc.cell - oRow * C;
  const wrapCol = (c: number) => wrap ? (((c % C) + C) % C) : c;
  const isEdge = (col: number, row: number): boolean => {
    for (const dc of [-1, 1]) { const nc = wrapCol(col + dc); if (nc >= 0 && nc < C && !cov[row * C + nc]) return true; }
    if ((row > 0 && !cov[(row - 1) * C + col]) || (row + 1 < R && !cov[(row + 1) * C + col])) return true;
    return Boolean(clip && ((!wrap && ((!clip.west && col <= 1) || (!clip.east && col >= C - 2))) || (!clip.top && row <= 1) || (!clip.bottom && row >= R - 2)));
  };
  let maxCornerM = 0;
  for (const r of [0, R - 1]) for (const c of wrap ? [0, C - 1, (oCol + (C >> 1)) % C] : [0, C - 1]) {
    const i = r * C + c;
    maxCornerM = Math.max(maxCornerM, distanceM(originTp, { lat: lats[i]!, lon: lonNear(lons[i]!, 0) }));
  }
  const domRad = Math.min(MAX_SUGGESTED_ROUTE_M, Math.max(MIN_DOMAIN_M, maxCornerM)), openCap = Math.min(MAX_SUGGESTED_ROUTE_M * OPEN_ROUTE_SHARE, domRad * OPEN_DOMAIN_FACTOR);
  let peakM = solved.dayPeakOpenM[origLoc.cell]!;
  for (let dr = -1; dr <= 1; dr++) {
    const nr = oRow + dr;
    if (nr >= 0 && nr < R) for (let dc = -1; dc <= 1; dc++) {
      const nc = wrapCol(oCol + dc);
      if (nc >= 0 && nc < C) peakM = Math.max(peakM, solved.dayPeakOpenM[nr * C + nc]!);
    }
  }
  // Triangles turn at most half the reach away. Out and return can go on to the open rings where terrain, not time, ends the reach.
  const maxReachM = Math.max(MIN_REACH_M, Math.min(openCap, peakM * REACH_FACTOR)), triMaxM = Math.min(Math.max(MIN_REACH_M, maxReachM / 2), domRad * TRI_DOMAIN_FACTOR, Math.max(dxM, dyM) >= WIDE_CELL_M ? TRI_TURN_HOURS * polar.trimSpeedKmh * 1000 : Infinity);
  const triScaleM = Math.max(MIN_TRI_SCALE_M, triMaxM), nRings = RING_EDGES.length;
  const wantOpen = mode === 'auto' || mode === 'open', edges: number[] = [...RING_EDGES, ...OPEN_RING_EDGES], farSpan = maxReachM / triScaleM - 2;
  if (farSpan > MIN_FAR_SPAN) for (let i = 1; i <= FAR_RINGS; i++) edges.push(OPEN_RING_EDGES.at(-1)! + farSpan * i / FAR_RINGS);
  const buckets: (CandidateVertex | undefined)[] = new Array(edges.length * SECTORS), eFld = new Float32Array(cells);
  const makeTp = (cell: number): XcTurnpoint => ({ lat: round5(lats[cell]!), lon: round5(lonNear(lons[cell]!, 0)), groundM: Math.round(gM[cell]!) });
  const cellEnergy = (cell: number, airMax: number): number => {
    if (!cov[cell] || !land[cell] || airMax < crM[cell]! + minClr) return 0;
    let en = 0;
    const late = dayF.length / 3;
    for (let k = 0; k < dayF.length; k++) {
      const fc = dayF[k]! * cells + cell, ceil = Math.min(ceilM[fc]!, airMax);
      if (!isHardHazard(L, fc, polar, true) && !unav[fc] && clM[fc]! > MIN_CRUISE_CLIMB_MPS && ceil >= crM[cell]! + minClr) {
        en += clM[fc]! * Math.min(MAX_HEIGHT_FACTOR, Math.max(MIN_HEIGHT_FACTOR, (ceil - crM[cell]!) / REFERENCE_HEIGHT_M))
          * (haz[fc] ? WIND_FACTOR : 1) * (k >= late ? LATE_FACTOR : 1);
      }
    }
    return en;
  };
  const dngFac = (cell: number, lat: number, lon: number, airMax: number): number => {
    if (!air) return 1;
    let peak = -Infinity;
    for (let k = 0; k < dayF.length; k++) {
      const c = Math.min(ceilM[dayF[k]! * cells + cell]!, airMax);
      if (c > peak) peak = c;
    }
    if (!Number.isFinite(peak) || peak <= crM[cell]! + MIN_DANGER_CEILING_M) return 1;
    return air.touchesDanger(lat, lon, Number.isFinite(gM[cell]!) ? gM[cell]! : crM[cell]!, Math.min(peak, crM[cell]! + DANGER_CHECK_M), peak) ? DANGER_FACTOR : 1;
  };

  const vertex = (tp: XcTurnpoint, fx: number, fy: number, cell: number, score: number): CandidateVertex =>
    ({ tp, fx, fy, clipped: isEdge(cell % C, (cell / C) | 0), distM: distanceM(originTp, tp), azDeg: bearingDeg(originTp, tp), score });
  const centreOf = (cell: number, score = 0) => vertex(makeTp(cell), cell % C, (cell / C) | 0, cell, score);

  for (let cell = 0; cell < cells; cell++) {
    if (!cov[cell] || !land[cell]) continue;
    const airMax = air ? air.maxAltitudeM(lats[cell]!, lons[cell]!, Number.isFinite(gM[cell]!) ? gM[cell]! : crM[cell]!, L.lowGroundM?.[cell]) : Infinity;
    const en = eFld[cell] = cellEnergy(cell, airMax);
    if (cell === origLoc.cell || en <= MIN_ENERGY) continue;
    const pt = { lat: lats[cell]!, lon: lonNear(lons[cell]!, 0) }, rawD = distanceM(originTp, pt);
    if (rawD < MIN_TURN_M || rawD > (wantOpen || mode === 'oar' ? maxReachM : triMaxM)) continue;
    const frac = rawD / triScaleM;
    let ring = rawD > triMaxM ? nRings : 0;
    const last = rawD > triMaxM ? edges.length - 1 : nRings - 1;
    while (ring < last && frac > edges[ring]!) ring++;
    const rLo = ring === 0 ? INNER_RING_SHARE : edges[ring - 1]!, rHi = edges[ring]!;
    const bias = RING_CENTRE_WEIGHT - RING_EDGE_PENALTY * Math.min(1, Math.abs(frac - 0.5 * (rLo + rHi)) / Math.max(MIN_HALF_WIDTH, 0.5 * (rHi - rLo)));
    const slot = ring * SECTORS + (Math.floor(bearingDeg(originTp, pt) / (360 / SECTORS)) % SECTORS);
    const score = en * bias * dngFac(cell, pt.lat, pt.lon, airMax);
    if (score > (buckets[slot]?.score ?? 0)) buckets[slot] = centreOf(cell, score);
  }

  const picked: CandidateVertex[] = [];
  for (const item of buckets.slice(0, nRings * SECTORS)) if (item) picked.push(item);
  picked.sort((a, b) => b.score - a.score);
  if (picked.length > MAX_RING_PICKS) picked.length = MAX_RING_PICKS;
  const seen = new Set<number>([origLoc.cell]);
  for (const item of picked) seen.add(item.fy * C + item.fx);

  const hasFlyableAdj = () => {
    for (let dr = -1; dr <= 1; dr++) {
      const nr = oRow + dr;
      if (nr >= 0 && nr < R) for (let dc = -1; dc <= 1; dc++) {
        const nc = wrapCol(oCol + dc), adj = nr * C + nc;
        if (nc >= 0 && nc < C && adj !== origLoc.cell && eFld[adj]! > MIN_ENERGY) return true;
      }
    }
    return false;
  };

  const isCoarse = Math.max(dxM, dyM) >= COARSE_GRID_M;
  const colOf = (c: number) => wrap ? ((c % C) + C) % C : Math.max(0, Math.min(C - 1, c));
  const safeAdj = (adj: number, ref: number): boolean => {
    if (adj === ref) return true;
    if (!cov[adj] || !land[adj]) return false;
    for (let k = 0; k < dayF.length; k++) {
      const off = dayF[k]! * cells, rfc = off + ref, afc = off + adj;
      if (!isHardHazard(L, rfc, polar, true) && !unav[rfc] && clM[rfc]! > MIN_CRUISE_CLIMB_MPS && ceilM[rfc]! >= crM[ref]! + minClr && (isHardHazard(L, afc, polar, true) || unav[afc])) return false;
    }
    return true;
  };
  /** A turnpoint inside a coarse cell, clear of the sea and of worse neighbours. Legs end at the outer cell centres, so it lies within them. */
  const insideCoarse = (lat: number, lon: number): CandidateVertex | null => {
    const loc = locateLatticePoint(L, lat, lon);
    if ((!wrap && (loc.fx <= 0 || loc.fx >= C - 1)) || loc.fy <= 0 || loc.fy >= R - 1) return null;
    const endCol = colOf(Math.round(loc.fx)), endRow = Math.max(0, Math.min(R - 1, Math.round(loc.fy))), endCell = endRow * C + endCol;
    if (!cov[endCell] || !land[endCell]) return null;
    const dfx = wrapDx(loc.fx - endCol, C, wrap), dfy = loc.fy - endRow;
    const adjCol = Math.abs(dfx) > CHECK_NEIGHBOR_CELLS ? colOf(endCol + Math.sign(dfx)) : endCol;
    const adjRow = Math.abs(dfy) > CHECK_NEIGHBOR_CELLS ? Math.max(0, Math.min(R - 1, endRow + Math.sign(dfy))) : endRow;
    if (!safeAdj(endRow * C + adjCol, endCell) || !safeAdj(adjRow * C + endCol, endCell) || !safeAdj(adjRow * C + adjCol, endCell)) return null;
    const subAir = air ? air.maxAltitudeM(lat, lon, Number.isFinite(gM[endCell]!) ? gM[endCell]! : crM[endCell]!, L.lowGroundM?.[endCell]) : Infinity;
    const en = air ? cellEnergy(endCell, subAir) : eFld[endCell]!;
    if (en <= MIN_ENERGY) return null;
    const tp: XcTurnpoint = { lat: round5(lat), lon: round5(lonNear(lon, 0)), groundM: Math.round(gM[endCell]!) };
    return vertex(tp, loc.fx, loc.fy, endCell, en * dngFac(endCell, tp.lat, tp.lon, subAir));
  };

  if (isCoarse && picked.length < MAX_COARSE_PICKS && (picked.length > 0 || hasFlyableAdj())) {
    const sub: CandidateVertex[] = [];
    for (let ring = 0; ring < nRings; ring++) {
      const rLo = ring === 0 ? INNER_RING_SHARE : RING_EDGES[ring - 1]!, rHi = RING_EDGES[ring]!, pM = Math.round(triScaleM * 0.5 * (rLo + rHi));
      if (pM < MIN_TRI_PROBE_M || pM > triMaxM) continue;
      const ringBias = 1 - RING_PENALTY * Math.abs(ring - PREFERRED_RING) / RING_DISTANCE_SCALE;
      for (let s = 0; s < SECTORS; s++) {
        if (buckets[ring * SECTORS + s]) continue;
        const dest = destinationPoint(originTp, (s + 0.5) * (360 / SECTORS), pM), v = insideCoarse(dest.lat, dest.lon);
        if (v && v.distM >= MIN_PROBE_TURN_M && v.distM <= triMaxM) sub.push({ ...v, score: v.score * ringBias });
      }
    }
    sub.sort((a, b) => b.score - a.score);
    for (let i = 0; i < sub.length && picked.length < MAX_COARSE_PICKS; i++) picked.push(sub[i]!);
  }
  const triVertexLimit = picked.length + 1;

  const probe = (brg: number, pM: number, minM: number, maxM: number, cap: number) => {
    if (picked.length >= cap || pM < minM) return;
    const dest = destinationPoint(originTp, brg, pM), loc = locateLatticePoint(L, dest.lat, dest.lon);
    if (loc.clipped || !cov[loc.cell] || !land[loc.cell] || eFld[loc.cell]! <= MIN_ENERGY || seen.has(loc.cell)) return;
    const v = centreOf(loc.cell);
    if (v.distM < MIN_PROBE_TURN_M || v.distM > maxM) return;
    seen.add(loc.cell);
    picked.push({ ...v, score: v.distM });
  };

  const bestBrg = solved.bestDayBearingDeg[origLoc.cell]!;
  if (wantOpen || mode === 'oar') {
    const axes = new Set<number>(PROBE_BEARINGS_DEG);
    if (bestBrg >= 0) { axes.add((bestBrg + 360) % 360); axes.add((bestBrg + 180) % 360); }
    for (const brg of axes) for (const fr of AXIS_PROBES) probe(brg, triMaxM * fr, MIN_TRI_PROBE_M, triMaxM * AXIS_REACH_FACTOR, MAX_AXIS_PICKS);
  }
  for (const item of buckets.slice(nRings * SECTORS)) if (item) { picked.push(item); seen.add(item.fy * C + item.fx); }
  const oarVertexLimit = picked.length + 1;
  if (wantOpen && bestBrg >= 0) {
    for (const dAz of OPEN_OFFSETS_DEG) {
      for (const fr of OPEN_PROBES) probe((bestBrg + dAz + 360) % 360, Math.min(openCap, maxReachM * fr), MIN_OPEN_PROBE_M, MAX_SUGGESTED_ROUTE_M, MAX_OPEN_PICKS);
    }
  }

  const vertices: CandidateVertex[] = [{ tp: originTp, fx: origLoc.fx, fy: origLoc.fy, clipped: origLoc.clipped, distM: 0, azDeg: 0, score: 0 }, ...picked];
  /** The flyable turnpoint nearest a place, for a finer search than the rings and probes. */
  const vertexAt = (lat: number, lon: number): CandidateVertex | null => {
    const { cell, clipped } = locateLatticePoint(L, lat, lon);
    return (isCoarse && insideCoarse(lat, lon)) || (clipped || eFld[cell]! <= MIN_ENERGY ? null : centreOf(cell));
  };
  return { vertices, triVertexLimit, oarVertexLimit, ...linkVertices(vertices, mode), vertexAt };
}
