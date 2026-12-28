/**
 * Radially stratified 8-ring x 12-sector + radial-corridor land turnpoint graph and L1-cached `V x V` pairwise geodesic matrix.
 */
import { bearingDeg, destinationPoint, distanceM, lonNear } from '@av/contracts/geometry';
import { MAX_SUGGESTED_ROUTE_M, type XcTurnpoint } from '@av/contracts/xc-route';
import type { SolvedXcFields } from './grid-solver.ts';
import { locateLatticePoint, type LatticeLocation, type XcLattice } from './lattice.ts';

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
  lattice: XcLattice,
  solved: SolvedXcFields,
  originTp: XcTurnpoint,
  origLoc: LatticeLocation,
  daylightFrames: readonly number[]
): CandidateGraph {
  const { columns: C, rows: R, dxM, dyM, covered, land, hazard, unavailable, climbMps, ceilingM, crestM, groundM, lats, lons } = lattice;
  const cells = C * R;
  const domainRadiusM = Math.max(20_000, 0.48 * Math.min(C * dxM, R * dyM));
  const openCapM = Math.min(MAX_SUGGESTED_ROUTE_M * 0.96, domainRadiusM * 1.08);
  const maxReachM = Math.max(24_000, Math.min(openCapM, solved.dayPeakOpenM[origLoc.cell]! * 1.15));
  // Closed-circuit vertices stay within half of `MAX_SUGGESTED_ROUTE_M` so out-and-returns and triangles remain <= 495 km
  const triMaxM = Math.min(maxReachM, domainRadiusM * 1.03, MAX_SUGGESTED_ROUTE_M * 0.49);
  const triScaleM = Math.max(28_000, triMaxM);

  const numRings = RING_EDGES.length;
  const ringBuckets: (CandidateVertex | undefined)[] = new Array(numRings * SECTORS);
  const cellEnergy = new Float32Array(cells);
  const makeTp = (cell: number): XcTurnpoint => ({
    lat: round5(lats[cell]!),
    lon: round5(lonNear(lons[cell]!, 0)),
    groundM: Math.round(groundM[cell]!)
  });

  for (let cell = 0; cell < cells; cell++) {
    if (!covered[cell] || !land[cell] || cell === origLoc.cell) continue;
    let energy = 0;
    for (let k = 0; k < daylightFrames.length; k++) {
      const fc = daylightFrames[k]! * cells + cell;
      if (!hazard[fc] && !unavailable[fc] && climbMps[fc]! > 0.12) {
        const marginFactor = Math.min(1.4, Math.max(0.4, (ceilingM[fc]! - crestM[cell]!) / 800));
        energy += climbMps[fc]! * marginFactor;
      }
    }
    cellEnergy[cell] = energy;
    if (energy <= 0.15) continue;

    const pt = { lat: lats[cell]!, lon: lonNear(lons[cell]!, 0) };
    const rawDistM = distanceM(originTp, pt);
    if (rawDistM < 3500 || rawDistM > triMaxM) continue;
    const tp = makeTp(cell);
    const distM = distanceM(originTp, tp);

    const frac = rawDistM / triScaleM;
    let ring = numRings - 1;
    for (let rIdx = 0; rIdx < numRings; rIdx++) {
      if (frac <= RING_EDGES[rIdx]!) { ring = rIdx; break; }
    }
    const rLo = ring === 0 ? 0.04 : RING_EDGES[ring - 1]!;
    const rHi = RING_EDGES[ring]!;
    const rMid = 0.5 * (rLo + rHi), rHalf = Math.max(0.03, 0.5 * (rHi - rLo));
    // Prefer high-climb cells centered within their radial band so rings cover ~15..245 km without radial gaps
    const centerBias = 1.2 - 0.35 * Math.min(1, Math.abs(frac - rMid) / rHalf);

    const azDeg = bearingDeg(originTp, pt);
    const sector = Math.floor(azDeg / (360 / SECTORS)) % SECTORS;
    const slot = ring * SECTORS + sector;
    const score = energy * centerBias;
    if (score > (ringBuckets[slot]?.score ?? 0)) {
      ringBuckets[slot] = {
        tp, fx: cell % C, fy: (cell / C) | 0, clipped: false, distM, azDeg: bearingDeg(originTp, tp), score
      };
    }
  }

  const picked: CandidateVertex[] = [];
  const seenCells = new Set<number>([origLoc.cell]);
  for (let slot = 0; slot < ringBuckets.length; slot++) {
    const item = ringBuckets[slot];
    if (item) {
      picked.push(item);
      seenCells.add(Math.round(item.fy) * C + Math.round(item.fx));
    }
  }

  // Triangle vertices use the 10-ring x 12-sector stratified set (capped at 96 so O(V^2) stays compact);
  // radial corridor probes join `oarVertexLimit` for dense O&R and Open distance refinement.
  picked.sort((a, b) => b.score - a.score);
  if (picked.length > 96) picked.length = 96;
  const triVertexLimit = picked.length + 1;

  const pushProbe = (brgDeg: number, probeM: number, minM: number, maxM: number, cap: number): void => {
    if (picked.length >= cap || probeM < minM) return;
    const dest = destinationPoint(originTp, brgDeg, probeM);
    const loc = locateLatticePoint(lattice, dest.lat, dest.lon);
    if (loc.clipped || !covered[loc.cell] || !land[loc.cell] || cellEnergy[loc.cell]! <= 0.15 || seenCells.has(loc.cell)) return;
    const tp = makeTp(loc.cell);
    const distM = distanceM(originTp, tp);
    if (distM < 4000 || distM > maxM) return;
    seenCells.add(loc.cell);
    picked.push({ tp, fx: loc.cell % C, fy: (loc.cell / C) | 0, clipped: false, distM, azDeg: bearingDeg(originTp, tp), score: distM });
  };

  const bestBrg = solved.bestDayBearingDeg[origLoc.cell]!;
  const corridorAxes = new Set<number>([0, 45, 90, 135, 180, 225, 270, 315]);
  if (bestBrg >= 0) {
    corridorAxes.add((bestBrg + 360) % 360);
    corridorAxes.add((bestBrg + 180) % 360);
  }
  for (const brg of corridorAxes) {
    for (const frac of [0.30, 0.35, 0.42, 0.50, 0.58, 0.68, 0.78, 0.90]) {
      pushProbe(brg, triMaxM * frac, 5000, triMaxM * 1.02, 124);
    }
  }

  const oarVertexLimit = picked.length + 1;

  if (bestBrg >= 0) {
    for (const dAz of [0, -18, 18, -36, 36]) {
      for (const frac of [0.55, 0.72, 0.86, 0.96, 1.05]) {
        pushProbe((bestBrg + dAz + 360) % 360, Math.min(openCapM, maxReachM * frac), 6000, MAX_SUGGESTED_ROUTE_M, 140);
      }
    }
  }

  const vertices: CandidateVertex[] = [
    { tp: originTp, fx: origLoc.fx, fy: origLoc.fy, clipped: origLoc.clipped, distM: 0, azDeg: 0, score: 0 },
    ...picked
  ];
  const V = vertices.length;
  const pairDistM = new Float64Array(V * V);
  const pairUx = new Float32Array(V * V);
  const pairUy = new Float32Array(V * V);

  for (let u = 0; u < V; u++) {
    const vu = vertices[u]!.tp;
    for (let v = 0; v < V; v++) {
      if (u === v) continue;
      const idx = u * V + v, vv = vertices[v]!.tp;
      pairDistM[idx] = distanceM(vu, vv);
      const rad = bearingDeg(vu, vv) * RAD;
      pairUx[idx] = Math.sin(rad);
      pairUy[idx] = Math.cos(rad);
    }
  }

  return { vertices, triVertexLimit, oarVertexLimit, pairDistM, pairUx, pairUy };
}
