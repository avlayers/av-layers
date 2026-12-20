/** Serve a bounded single-frame atmospheric cross-section over native profile columns. */
import { gridSpacingM, sha256Hex, sparseCoverageLookup, type ManifestV5 } from '@av/contracts';
import {
  DEFAULT_TRANSECT_COLUMNS, isWaveCapableGridKm, MAX_TRANSECT_COLUMNS, MAX_TRANSECT_R2_READS,
  MAX_TRANSECT_RANGE_BYTES, MAX_TRANSECT_RESPONSE_BYTES, type TransectColumn, type TransectResponse
} from '@av/contracts/transect';
import { planSample, planShardedPackedSample, readProfileRecord, samplingCovered, type NativeProfile, type SamplePlan } from '@av/forecast';
import {
  effectiveCloudHumidityPercent, geometricWFromOmegaMps, potentialTemperatureK,
  specificHumidityFromDewPointKgKg, THERMODYNAMIC_CONSTANTS
} from '@av/thermodynamics';
import { openPointCoverage } from './coverage';
import { cached, canonicalRequest, response } from './http';
import { readPackedRanges, type PackedRange } from './packed-ranges';
import { readCoordinatePair } from './point-query';
import { fail } from './problem';
import { MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST, reserveAllocation, waitFor, type WaitContext } from './resources';

const R = 6_371_229, D = Math.PI / 180, K0 = THERMODYNAMIC_CONSTANTS.kelvinOffset;
/** Always bridge intra-row gaps up to this size to cut R2 read count at negligible byte cost. */
const MAX_TRANSECT_COALESCE_GAP_BYTES = 4096;
type Pt = { lat: number; lon: number };
type Station = Pt & { distanceM: number; bearingDeg: number };
type Read = { cell: number; offset: number; length: number };
type Range = PackedRange & { shardKey: string; items: Read[] };

const rnd = (v: number, s: number) => Math.round(v * s) / s;
const fin = (v: number, s: number) => Number.isFinite(v) ? rnd(v, s) : null;

function distM(a: Pt, b: Pt): number {
  const dLat = (b.lat - a.lat) * D, dLon = (b.lon - a.lon) * D;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * D) * Math.cos(b.lat * D) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function bearingDeg(a: Pt, b: Pt): number {
  const l1 = a.lat * D, l2 = b.lat * D, dl = (b.lon - a.lon) * D;
  return (Math.atan2(Math.sin(dl) * Math.cos(l2), Math.cos(l1) * Math.sin(l2) - Math.sin(l1) * Math.cos(l2) * Math.cos(dl)) / D + 360) % 360;
}

function slerp(a: Pt, b: Pt, f: number): Pt {
  if (f <= 0) return a;
  if (f >= 1) return b;
  const d = distM(a, b) / R;
  if (d < 1e-9) return a;
  const l1 = a.lat * D, n1 = a.lon * D, l2 = b.lat * D, n2 = b.lon * D;
  const sd = Math.sin(d), w1 = Math.sin((1 - f) * d) / sd, w2 = Math.sin(f * d) / sd;
  const x = w1 * Math.cos(l1) * Math.cos(n1) + w2 * Math.cos(l2) * Math.cos(n2);
  const y = w1 * Math.cos(l1) * Math.sin(n1) + w2 * Math.cos(l2) * Math.sin(n2);
  const z = w1 * Math.sin(l1) + w2 * Math.sin(l2);
  return { lat: Math.atan2(z, Math.hypot(x, y)) / D, lon: Math.atan2(y, x) / D };
}

function parseQuery(m: ManifestV5, url: URL) {
  const rawPts = url.searchParams.get('points');
  if (!rawPts) fail(400, 'invalid-query', 'Select at least two transect points');
  const pairs = rawPts.split(';');
  if (pairs.length < 2) fail(400, 'invalid-query', 'Select at least two transect points');
  if (pairs.length > MAX_TRANSECT_COLUMNS) fail(429, 'sample-limit', `Select at most ${MAX_TRANSECT_COLUMNS} transect points`);
  const points = pairs.map(pair => {
    const p = pair.split(',');
    if (p.length !== 2) fail(400, 'invalid-query', 'Invalid coordinate pair');
    return readCoordinatePair(p[0], p[1]);
  });
  const rawCols = url.searchParams.get('columns');
  let columns = DEFAULT_TRANSECT_COLUMNS;
  if (rawCols !== null) {
    if (!/^[1-9][0-9]*$/.test(rawCols)) fail(400, 'invalid-query', 'Invalid columns count');
    columns = Number(rawCols);
    if (!Number.isSafeInteger(columns) || columns < 2) fail(400, 'invalid-query', 'Select at least 2 transect columns');
    if (columns > MAX_TRANSECT_COLUMNS) fail(429, 'sample-limit', `Select at most ${MAX_TRANSECT_COLUMNS} transect columns`);
  }
  const frameId = url.searchParams.get('frame') ?? m.frames[0]!.id;
  if (!frameId || frameId === 'all' || frameId.includes(',')) fail(400, 'invalid-query', 'Transect requires a single frame');
  const frameIndex = m.frames.findIndex(item => item.id === frameId);
  if (frameIndex < 0) fail(404, 'unknown-frame', 'Unknown frame');
  return { points, columns, frame: m.frames[frameIndex]!, frameIndex };
}

function sampleStations(points: readonly Pt[], count: number): { stations: Station[]; lengthM: number } {
  const clean: Pt[] = [points[0]!];
  for (let i = 1; i < points.length; i++) if (distM(clean[clean.length - 1]!, points[i]!) > 0) clean.push(points[i]!);
  if (clean.length < 2) fail(400, 'invalid-query', 'Transect points must span a positive distance');
  const cum = [0];
  for (let i = 1; i < clean.length; i++) cum.push(cum[i - 1]! + distM(clean[i - 1]!, clean[i]!));
  const lengthM = cum[cum.length - 1]!;
  const stations: Station[] = [];
  for (let i = 0, leg = 0; i < count; i++) {
    const d = i === count - 1 ? lengthM : lengthM * i / (count - 1);
    while (leg < clean.length - 2 && d > cum[leg + 1]!) leg++;
    const from = clean[leg]!, to = clean[leg + 1]!, end = cum[leg + 1]!;
    const fraction = (d - cum[leg]!) / (end - cum[leg]!);
    const at = d === end ? to : slerp(from, to, fraction);
    // Use the farther endpoint. Interpolation can round onto the nearer one.
    const tangent = fraction > 0.5 ? (bearingDeg(at, from) + 180) % 360 : bearingDeg(at, to);
    stations.push({ distanceM: rnd(d, 10), lat: rnd(at.lat, 1e5), lon: rnd(at.lon, 1e5), bearingDeg: rnd(tangent, 10) % 360 });
  }
  return { stations, lengthM: rnd(lengthM, 10) };
}

function coalesceRanges(byShard: Map<string, { shard: PackedRange['shard']; items: Read[] }>): Range[] {
  const ranges: Range[] = [];
  let totalBytes = 0;
  for (const [shardKey, { shard, items }] of byShard) {
    items.sort((a, b) => a.offset - b.offset);
    let cur: Range | undefined;
    for (const it of items) {
      if (cur && it.offset <= cur.offset + cur.length) {
        const end = Math.max(cur.offset + cur.length, it.offset + it.length);
        totalBytes += end - (cur.offset + cur.length);
        cur.length = end - cur.offset;
        cur.items.push(it);
      } else {
        cur = { shardKey, shard, offset: it.offset, length: it.length, items: [it] };
        totalBytes += it.length;
        ranges.push(cur);
      }
    }
  }
  if (totalBytes > MAX_TRANSECT_RANGE_BYTES) fail(429, 'sample-limit', 'Transect exceeds the byte budget');
  const gaps: { index: number; gap: number }[] = [];
  for (let i = 0; i < ranges.length - 1; i++) {
    if (ranges[i]!.shardKey !== ranges[i + 1]!.shardKey) continue;
    gaps.push({ index: i, gap: ranges[i + 1]!.offset - (ranges[i]!.offset + ranges[i]!.length) });
  }
  gaps.sort((a, b) => a.gap - b.gap);
  const joined = new Set<number>();
  let next = 0, remaining = ranges.length;
  while (next < gaps.length && gaps[next]!.gap <= MAX_TRANSECT_COALESCE_GAP_BYTES && totalBytes + gaps[next]!.gap <= MAX_TRANSECT_RANGE_BYTES) {
    joined.add(gaps[next]!.index);
    totalBytes += gaps[next]!.gap;
    remaining--;
    next++;
  }
  // Drop whole concurrency waves only while the combined gap bytes stay within the byte budget.
  while (remaining > MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST) {
    const needed = ((remaining - 1) % MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST) + 1;
    if (next + needed > gaps.length) break;
    let cost = 0;
    for (let k = 0; k < needed; k++) cost += gaps[next + k]!.gap;
    if (totalBytes + cost > MAX_TRANSECT_RANGE_BYTES) break;
    for (let k = 0; k < needed; k++) joined.add(gaps[next + k]!.index);
    totalBytes += cost;
    remaining -= needed;
    next += needed;
  }
  const merged: Range[] = [];
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i]!;
    if (i > 0 && joined.has(i - 1)) {
      const prev = merged[merged.length - 1]!;
      prev.length = r.offset + r.length - prev.offset;
      prev.items.push(...r.items);
    } else merged.push(r);
  }
  if (merged.length > MAX_TRANSECT_R2_READS) fail(429, 'sample-limit', 'Transect exceeds the range read budget');
  return merged;
}

function buildColumn(st: Station, prof: NativeProfile | undefined): TransectColumn {
  if (!prof || prof.status === 'outside-domain') return { ...st, status: 'outside-domain', terrainM: null, z: [], theta: [], w: [], rh: [], uAlong: [], vCross: [] };
  const rad = st.bearingDeg * D, sinB = Math.sin(rad), cosB = Math.cos(rad);
  const z: (number | null)[] = [], theta: (number | null)[] = [], w: (number | null)[] = [], rh: (number | null)[] = [], uAlong: (number | null)[] = [], vCross: (number | null)[] = [];
  for (const lv of prof.levels) {
    z.push(lv.heightM !== null ? rnd(lv.heightM, 10) : null);
    theta.push(lv.temperatureC !== null && lv.pressureHpa !== null ? fin(potentialTemperatureK(lv.temperatureC + K0, lv.pressureHpa), 100) : null);
    const q = lv.dewPointC !== null && lv.pressureHpa !== null ? specificHumidityFromDewPointKgKg(lv.dewPointC, lv.pressureHpa) : 0;
    w.push(lv.omegaPaS !== null && lv.pressureHpa !== null && lv.temperatureC !== null ? fin(geometricWFromOmegaMps(lv.omegaPaS, lv.pressureHpa, lv.temperatureC, Number.isFinite(q) ? q : 0), 100) : null);
    rh.push(lv.temperatureC !== null && lv.dewPointC !== null ? fin(effectiveCloudHumidityPercent(lv.temperatureC, lv.dewPointC), 10) : null);
    const hasWind = lv.uWindMps !== null && lv.vWindMps !== null;
    uAlong.push(hasWind ? fin(lv.uWindMps! * sinB + lv.vWindMps! * cosB, 100) : null);
    vCross.push(hasWind ? fin(lv.uWindMps! * cosB - lv.vWindMps! * sinB, 100) : null);
  }
  return { ...st, status: prof.status, terrainM: prof.modelTerrainM, z, theta, w, rh, uAlong, vCross };
}

export async function serveTransect(request: Request, bucket: R2Bucket, ctx: WaitContext, m: ManifestV5, url: URL): Promise<Response> {
  const surface = m.surfaces.find(item => item.kind === 'native');
  if (!surface?.profiles) fail(409, 'profile-unavailable', 'This build has no native profiles');
  const { points, columns, frame, frameIndex } = parseQuery(m, url);
  const { stations, lengthM } = sampleStations(points, columns);
  const canonical = canonicalRequest(request, url, { points: points.map(p => `${p.lat},${p.lon}`).join(';'), frame: frame.id, columns: String(columns) });
  return cached(canonical, m.expiresAt, ctx, async () => {
    const profiles = surface.profiles!, estimated = Math.min(MAX_TRANSECT_RESPONSE_BYTES, 4096 + columns * (256 + profiles.levelCount * 48));
    const releases: (() => void)[] = [reserveAllocation(estimated)];
    try {
      const lease = await openPointCoverage(bucket, surface, stations, ctx, m.descriptors.bounds, request.signal, 'profile', m.tool.pagedCoverage?.[surface.coverage.hash]);
      releases.push(lease.release);
      const { coverage } = lease, group = profiles.groups.find(g => frameIndex >= g.firstFrame && frameIndex < g.firstFrame + g.frameCount);
      if (!group) fail(503, 'publication-invalid', 'Missing atmospheric profile group');
      const layout = coverage.profileLayouts.get(`${group.frameCount}:${profiles.recordBytes}`);
      if (!layout) fail(503, 'publication-invalid', 'Missing atmospheric profile layout');
      const stationDonors: (number | null)[] = [], unique = new Map<number, SamplePlan>();
      for (const st of stations) {
        const nb = samplingCovered(coverage.mask, st.lat, st.lon) ? planSample(surface.grid, st.lat, st.lon) : null;
        const donor = nb?.contributors.filter(c => sparseCoverageLookup(coverage.mask.coverage, c.column, c.row)?.output).sort((a, b) => b.weight - a.weight)[0];
        stationDonors.push(donor ? donor.index : null);
        if (donor && !unique.has(donor.index)) unique.set(donor.index, { contributors: [{ ...donor, weight: 1 }], byteRange: { offset: 0, length: 0 } });
      }
      const ch = frameIndex - group.firstFrame, byShard = new Map<string, { shard: PackedRange['shard']; items: Read[] }>();
      for (const [cell, plan] of unique) {
        const packed = planShardedPackedSample(layout, plan, [ch], group.shards), shard = group.shards[packed.shard]!, key = `${shard.key}:${shard.sha256}`;
        const item: Read = { cell, offset: packed.byteRange.offset, length: packed.byteRange.length };
        const entry = byShard.get(key);
        if (entry) entry.items.push(item); else byShard.set(key, { shard, items: [item] });
      }
      const ranges = coalesceRanges(byShard), decoded = new Map<number, NativeProfile>();
      if (ranges.length) {
        await readPackedRanges(bucket, ctx, request.signal, m.expiresAt, 'profile', ranges, (range, bytes) => {
          for (const it of range.items) {
            try { decoded.set(it.cell, readProfileRecord(bytes.subarray(it.offset - range.offset, it.offset - range.offset + it.length))); }
            catch { fail(503, 'publication-invalid', 'Invalid atmospheric profile record'); }
          }
        }, MAX_TRANSECT_RANGE_BYTES);
      }
      const gridKm = rnd(gridSpacingM(surface.grid) / 1000, 1000);
      const result: TransectResponse = {
        version: 1, model: m.model, buildId: m.buildId, cycle: m.cycle, createdAt: m.createdAt, expiresAt: m.expiresAt,
        frame, gridKm, waveCapable: isWaveCapableGridKm(gridKm), lengthM,
        columns: stations.map((st, i) => buildColumn(st, stationDonors[i] !== null ? decoded.get(stationDonors[i]!) : undefined))
      };
      const encoded = new TextEncoder().encode(JSON.stringify(result));
      if (encoded.byteLength > MAX_TRANSECT_RESPONSE_BYTES) fail(429, 'sample-limit', 'Transect response exceeds the byte budget');
      return response(encoded, 'application/json; charset=utf-8', m.expiresAt, await waitFor(sha256Hex(encoded), request.signal));
    } finally { for (const release of releases) release(); }
  }, 'transect-v1');
}
