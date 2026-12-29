/** Land turnpoints by ring and sector, radial probes and directed legs for the requested mode. */
import { bearingDeg, destinationPoint, distanceM, lonNear } from '@av/contracts/geometry';
import { MAX_SUGGESTED_ROUTE_M, type XcQueryMode, type XcTurnpoint } from '@av/contracts/xc-route';
import { isHardHazard, type SolvedXcFields } from './grid-solver.ts';
import { locateLatticePoint, type LatticeLocation, type XcLattice } from './lattice.ts';
import { wingFromSpeedKmh, type XcWingPolar } from './polar.ts';

const RAD = Math.PI / 180;
const round5 = (v: number) => Math.round(v * 1e5) / 1e5;

interface CandidateVertex {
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

const RING_EDGES = [0.14, 0.23, 0.32, 0.41, 0.50, 0.59, 0.68, 0.78, 0.89, 1.0] as const;
const SECTORS = 12;

export function buildCandidateGraph(
  lattice: XcLattice, solved: SolvedXcFields, originTp: XcTurnpoint, origLoc: LatticeLocation, daylightFrames: readonly number[],
  polar: XcWingPolar = wingFromSpeedKmh(), mode: XcQueryMode = 'auto'
): CandidateGraph {
  const { columns: C, rows: R, dxM, dyM, covered, land, hazard, unavailable, climbMps, ceilingM, crestM, groundM, lats, lons, wrapLongitude: wrap, airspace } = lattice;
  const cells = C * R;
  const oRow = (origLoc.cell / C) | 0, oCol = origLoc.cell - oRow * C;
  const wrapCol = (c: number) => wrap ? (((c % C) + C) % C) : c;
  let maxCornerM = 0;
  for (const r of [0, R - 1]) {
    for (const c of wrap ? [0, C - 1, (oCol + (C >> 1)) % C] : [0, C - 1]) {
      const i = r * C + c;
      maxCornerM = Math.max(maxCornerM, distanceM(originTp, { lat: lats[i]!, lon: lonNear(lons[i]!, 0) }));
    }
  }
  const domRad = Math.min(MAX_SUGGESTED_ROUTE_M, Math.max(20_000, maxCornerM));
  const openCap = Math.min(MAX_SUGGESTED_ROUTE_M * 0.96, domRad * 1.08);
  let peakM = solved.dayPeakOpenM[origLoc.cell]!;
  for (let dr = -1; dr <= 1; dr++) {
    const nr = oRow + dr;
    if (nr < 0 || nr >= R) continue;
    for (let dc = -1; dc <= 1; dc++) {
      const nc = wrapCol(oCol + dc);
      if (nc >= 0 && nc < C && solved.dayPeakOpenM[nr * C + nc]! > peakM) peakM = solved.dayPeakOpenM[nr * C + nc]!;
    }
  }
  const maxReachM = Math.max(24_000, Math.min(openCap, peakM * 1.15));
  const triMaxM = Math.min(maxReachM, domRad * 1.03, MAX_SUGGESTED_ROUTE_M * 0.49);
  const triScaleM = Math.max(28_000, triMaxM);
  const nRings = RING_EDGES.length;
  const buckets: (CandidateVertex | undefined)[] = new Array(nRings * SECTORS);
  const energyField = new Float32Array(cells);
  const makeTp = (cell: number): XcTurnpoint => ({
    lat: round5(lats[cell]!), lon: round5(lonNear(lons[cell]!, 0)), groundM: Math.round(groundM[cell]!)
  });
  const cellEnergy = (cell: number, airMax: number): number => {
    if (!covered[cell] || !land[cell] || airMax < crestM[cell]! + 150) return 0;
    let en = 0;
    const lateStart = daylightFrames.length / 3;
    for (let k = 0; k < daylightFrames.length; k++) {
      const fc = daylightFrames[k]! * cells + cell;
      const ceil = Math.min(ceilingM[fc]!, airMax);
      if (!isHardHazard(lattice, fc, polar, true) && !unavailable[fc] && climbMps[fc]! > 0.12 && ceil > crestM[cell]! + 150) {
        const persist = k >= lateStart ? 1.25 : 1;
        en += climbMps[fc]! * Math.min(1.4, Math.max(0.4, (ceil - crestM[cell]!) / 800)) * (hazard[fc] ? 0.85 : 1) * persist;
      }
    }
    return en;
  };

  const cellDangerFactor = (cell: number, lat: number, lon: number, airMax: number): number => {
    if (!airspace?.touchesDanger) return 1;
    let peak = -Infinity;
    for (let k = 0; k < daylightFrames.length; k++) {
      const ceil = Math.min(ceilingM[daylightFrames[k]! * cells + cell]!, airMax);
      if (ceil > peak) peak = ceil;
    }
    if (!Number.isFinite(peak) || peak <= crestM[cell]! + 150) return 1;
    const gRef = Number.isFinite(groundM[cell]!) ? groundM[cell]! : crestM[cell]!;
    return airspace.touchesDanger(lat, lon, gRef, Math.min(peak, crestM[cell]! + 200), peak) ? 0.85 : 1;
  };

  for (let cell = 0; cell < cells; cell++) {
    if (!covered[cell] || !land[cell]) continue;
    const airMax = airspace ? airspace.maxAltitudeM(lats[cell]!, lons[cell]!, Number.isFinite(groundM[cell]!) ? groundM[cell]! : crestM[cell]!) : Infinity;
    const en = cellEnergy(cell, airMax);
    energyField[cell] = en;
    if (cell === origLoc.cell || en <= 0.15) continue;

    const pt = { lat: lats[cell]!, lon: lonNear(lons[cell]!, 0) };
    const rawD = distanceM(originTp, pt);
    if (rawD < 3500 || rawD > triMaxM) continue;
    const tp = makeTp(cell), distM = distanceM(originTp, tp), frac = rawD / triScaleM;
    let ring = nRings - 1;
    for (let i = 0; i < nRings; i++) if (frac <= RING_EDGES[i]!) { ring = i; break; }
    const rLo = ring === 0 ? 0.04 : RING_EDGES[ring - 1]!, rHi = RING_EDGES[ring]!;
    const bias = 1.2 - 0.35 * Math.min(1, Math.abs(frac - 0.5 * (rLo + rHi)) / Math.max(0.03, 0.5 * (rHi - rLo)));
    const slot = ring * SECTORS + (Math.floor(bearingDeg(originTp, pt) / (360 / SECTORS)) % SECTORS);
    const score = en * bias * cellDangerFactor(cell, pt.lat, pt.lon, airMax);
    if (score > (buckets[slot]?.score ?? 0)) {
      buckets[slot] = { tp, fx: cell % C, fy: (cell / C) | 0, clipped: false, distM, azDeg: bearingDeg(originTp, tp), score };
    }
  }

  const picked: CandidateVertex[] = [];
  for (const item of buckets) if (item) picked.push(item);
  picked.sort((a, b) => b.score - a.score);
  if (picked.length > 96) picked.length = 96;
  const seen = new Set<number>([origLoc.cell]);
  for (const item of picked) seen.add(item.fy * C + item.fx);

  const hasFlyableAdj = () => {
    for (let dr = -1; dr <= 1; dr++) {
      const nr = oRow + dr;
      if (nr < 0 || nr >= R) continue;
      for (let dc = -1; dc <= 1; dc++) {
        const nc = wrapCol(oCol + dc), adj = nr * C + nc;
        if (nc >= 0 && nc < C && adj !== origLoc.cell && energyField[adj]! > 0.15) return true;
      }
    }
    return false;
  };

  if (Math.max(dxM, dyM) >= 12_000 && picked.length < 76 && (picked.length > 0 || hasFlyableAdj())) {
    const colOf = (c: number) => wrap ? ((c % C) + C) % C : Math.max(0, Math.min(C - 1, c));
    const safeAdj = (adj: number, refCell: number): boolean => {
      if (adj === refCell) return true;
      if (!covered[adj] || !land[adj]) return false;
      for (let k = 0; k < daylightFrames.length; k++) {
        const off = daylightFrames[k]! * cells, rfc = off + refCell;
        if (!isHardHazard(lattice, rfc, polar, true) && !unavailable[rfc] && climbMps[rfc]! > 0.12 && ceilingM[rfc]! > crestM[refCell]! + 150) {
          const afc = off + adj;
          if (isHardHazard(lattice, afc, polar, true) || unavailable[afc]) return false;
        }
      }
      return true;
    };
    const sub: CandidateVertex[] = [];
    for (let ring = 0; ring < nRings; ring++) {
      const rLo = ring === 0 ? 0.04 : RING_EDGES[ring - 1]!, rHi = RING_EDGES[ring]!;
      const pM = Math.round(triScaleM * 0.5 * (rLo + rHi));
      if (pM < 5000 || pM > triMaxM) continue;
      const ringBias = 1 - 0.18 * Math.abs(ring - 4) / 5;
      for (let s = 0; s < SECTORS; s++) {
        if (buckets[ring * SECTORS + s]) continue;
        const dest = destinationPoint(originTp, (s + 0.5) * (360 / SECTORS), pM), loc = locateLatticePoint(lattice, dest.lat, dest.lon);
        if (loc.clipped) continue;
        const endCol = colOf(Math.round(loc.fx)), endRow = Math.max(0, Math.min(R - 1, Math.round(loc.fy)));
        const endCell = endRow * C + endCol;
        if (!covered[endCell] || !land[endCell]) continue;
        const dfx = wrap ? ((((loc.fx - endCol + C * 0.5) % C) + C) % C) - C * 0.5 : loc.fx - endCol;
        const dfy = loc.fy - endRow;
        const adjCol = Math.abs(dfx) > 0.15 ? colOf(endCol + Math.sign(dfx)) : endCol;
        const adjRow = Math.abs(dfy) > 0.15 ? Math.max(0, Math.min(R - 1, endRow + Math.sign(dfy))) : endRow;
        if (!safeAdj(endRow * C + adjCol, endCell) || !safeAdj(adjRow * C + endCol, endCell) || !safeAdj(adjRow * C + adjCol, endCell)) continue;
        const subAir = airspace ? airspace.maxAltitudeM(dest.lat, dest.lon, Number.isFinite(groundM[endCell]!) ? groundM[endCell]! : crestM[endCell]!) : Infinity;
        const en = airspace ? cellEnergy(endCell, subAir) : energyField[endCell]!;
        if (en <= 0.15) continue;
        const tp: XcTurnpoint = { lat: round5(dest.lat), lon: round5(lonNear(dest.lon, 0)), groundM: Math.round(groundM[endCell]!) };
        const distM = distanceM(originTp, tp);
        if (distM < 4000 || distM > triMaxM) continue;
        sub.push({ tp, fx: loc.fx, fy: loc.fy, clipped: false, distM, azDeg: bearingDeg(originTp, tp), score: en * ringBias * cellDangerFactor(endCell, tp.lat, tp.lon, subAir) });
      }
    }
    sub.sort((a, b) => b.score - a.score);
    for (let i = 0; i < sub.length && picked.length < 76; i++) picked.push(sub[i]!);
  }
  const triVertexLimit = picked.length + 1;

  const probe = (brg: number, pM: number, minM: number, maxM: number, cap: number) => {
    if (picked.length >= cap || pM < minM) return;
    const dest = destinationPoint(originTp, brg, pM), loc = locateLatticePoint(lattice, dest.lat, dest.lon);
    if (loc.clipped || !covered[loc.cell] || !land[loc.cell] || energyField[loc.cell]! <= 0.15 || seen.has(loc.cell)) return;
    const tp = makeTp(loc.cell), distM = distanceM(originTp, tp);
    if (distM < 4000 || distM > maxM) return;
    seen.add(loc.cell);
    picked.push({ tp, fx: loc.cell % C, fy: (loc.cell / C) | 0, clipped: false, distM, azDeg: bearingDeg(originTp, tp), score: distM });
  };

  const bestBrg = solved.bestDayBearingDeg[origLoc.cell]!;
  const wantOpen = mode === 'auto' || mode === 'open';
  if (wantOpen || mode === 'oar') {
    const axes = new Set<number>([0, 45, 90, 135, 180, 225, 270, 315]);
    if (bestBrg >= 0) { axes.add((bestBrg + 360) % 360); axes.add((bestBrg + 180) % 360); }
    for (const brg of axes) for (const fr of [0.30, 0.35, 0.42, 0.50, 0.58, 0.68, 0.78, 0.90]) probe(brg, triMaxM * fr, 5000, triMaxM * 1.02, 124);
  }
  const oarVertexLimit = picked.length + 1;
  if (wantOpen && bestBrg >= 0) {
    for (const dAz of [0, -18, 18, -36, 36]) {
      for (const fr of [0.55, 0.72, 0.86, 0.96, 1.05]) probe((bestBrg + dAz + 360) % 360, Math.min(openCap, maxReachM * fr), 6000, MAX_SUGGESTED_ROUTE_M, 140);
    }
  }

  const vertices: CandidateVertex[] = [{ tp: originTp, fx: origLoc.fx, fy: origLoc.fy, clipped: origLoc.clipped, distM: 0, azDeg: 0, score: 0 }, ...picked];
  const V = vertices.length, pairDistM = new Float64Array(V * V), pairUx = new Float32Array(V * V), pairUy = new Float32Array(V * V);
  for (let u = 0; u < V; u++) {
    const vu = vertices[u]!.tp, end = mode === 'oar' && u !== 0 ? 1 : V;
    for (let v = 0; v < end; v++) {
      if (u === v) continue;
      const idx = u * V + v, vv = vertices[v]!.tp, rad = bearingDeg(vu, vv) * RAD;
      pairDistM[idx] = distanceM(vu, vv); pairUx[idx] = Math.sin(rad); pairUy[idx] = Math.cos(rad);
    }
  }
  return { vertices, triVertexLimit, oarVertexLimit, pairDistM, pairUx, pairUy };
}
