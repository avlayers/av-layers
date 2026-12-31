import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import pMap from 'p-map';
import {
  boundsOverlap, normalizeLon, parseBoundedJson, renderedFrames, sameObjectRef,
  type GeographicBounds, type ManifestV5
} from '@av/contracts';
import type { RouteWeatherManifest } from '@av/contracts/route-weather';
import { assertWindFrameLayout, parseWindFrame, WIND_INDEX_ENTRIES, windDataSchema, type WindFrame } from '@av/contracts/wind-data';
import {
  encodeXcBearing, encodeXcFile, encodeXcKm, encodeXcTile, XC_CELL_COVERED, XC_CELL_LAND,
  XC_DETAIL_ZOOM, XC_FRAME_DAYLIGHT, XC_FRAME_HAZARD, XC_FRAME_UNAVAILABLE, XC_OVERVIEW_ZOOM,
  XC_POLARS, XC_TILE_BYTES, xcTileBounds, type XcTile
} from '@av/contracts/xc-file';
import {
  buildMapDataXcLattice, captureRouteFrames, isHardHazard, xcHazardInputs, locateLatticePoint, solveXcGrid, XC_POLAR_PRESETS,
  XC_SEVERE_ROUTE, XC_SEVERE_STORM,
  type ChunkSpan, type MapDataChunkProvider, type XcAirspaceIndex, type XcFrameMeta
} from '@av/xc';
import type { BuildStore } from './build-reader.ts';
import { sha256Hex } from './storage.ts';

const OVERVIEW_MAX_SIDE = 180;
const DETAIL_SIDE = 128;
/** Side-length multipliers tried when a compressed tile exceeds `XC_TILE_BYTES` (128, 96, 64 for detail tiles). */
const TILE_STEP_SCALES = [1, 0.75, 0.5] as const;
const MAX_TILE_POOL_HALF_SPAN = 8;
/** Corridor proximity (m) within which severe heavy rain / extreme gusts hatch alongside flyable (>= 10 km) XC air. */
const ROUTE_HAZARD_CORRIDOR_M = 50_000;
const MIN_CORRIDOR_XC_KM = 10;

interface SteppedXcTile {
  readonly tile: string;
  readonly columns: number;
  readonly rows: number;
  readonly bytes: number;
}

interface BuildXcFileOutcome {
  readonly bytes: Uint8Array;
  readonly tiles: number;
  readonly detailTiles: number;
  readonly frames: number;
  readonly largestTile: number;
  readonly largestTileId: string;
  readonly steppedTiles?: readonly SteppedXcTile[];
}

interface QuantizedPolarPlanes {
  readonly open: Uint8Array;
  readonly closed: Uint8Array;
  readonly dir: Uint8Array;
}

function sha256Raw(bytes: Uint8Array): Buffer {
  return createHash('sha256').update(bytes).digest();
}

function equal32(a: Uint8Array, b: Uint8Array, bOff: number): boolean {
  for (let i = 0; i < 32; i++) {
    if (a[i] !== b[bOff + i]) return false;
  }
  return true;
}

type RouteFrameSink = Parameters<typeof captureRouteFrames>[0];
/** The manifest fields both XC products read. */
export type XcManifest = RouteWeatherManifest & Pick<ManifestV5, 'descriptors'>;

/** Both XC products use the same verified descriptors, shards and indexed partial reads. */
export async function readXcLattice(
  store: BuildStore,
  manifest: XcManifest,
  mapDataRef: { readonly bytes: number; readonly sha256: string },
  signal?: AbortSignal,
  airspace?: XcAirspaceIndex,
  onRouteFrame?: RouteFrameSink
) {
  if (manifest.mapData && !sameObjectRef(manifest.mapData, mapDataRef)) {
    throw new Error(`Manifest mapData reference mismatch for ${manifest.model}/${manifest.buildId}`);
  }
  const prefix = `builds/${manifest.model}/${manifest.buildId}`;
  const rootObj = await store.get(`${prefix}/map-data.json`, undefined, mapDataRef.bytes, signal);
  if (!rootObj || rootObj.bytes.byteLength !== mapDataRef.bytes || sha256Hex(rootObj.bytes) !== mapDataRef.sha256) {
    throw new Error(`Missing or corrupt map-data.json for ${manifest.model}/${manifest.buildId}`);
  }
  const root = windDataSchema.parse(parseBoundedJson(rootObj.bytes));
  if (root.model !== manifest.model || root.buildId !== manifest.buildId) throw new Error('Map data identity mismatch');

  const expectedFrames = renderedFrames(manifest);
  if (root.frames.length !== expectedFrames.length || root.frames.some((ref, i) => ref.id !== expectedFrames[i]!.id)) {
    throw new Error(`Map data frames differ from rendered manifest frames for ${manifest.model}/${manifest.buildId}`);
  }

  const native = manifest.surfaces.find(s => s.kind === 'native') ?? manifest.surfaces[0]!;
  const fine = manifest.surfaces.find(s => s.kind === 'fine') ?? native;
  const frameRefs = new Map(root.frames.map(r => [r.id, r]));
  const frames: XcFrameMeta[] = expectedFrames.map(m => ({
    id: m.id,
    validTime: m.validTime,
    validMs: Date.parse(m.validTime)
  }));

  // Coalesced cache of verified `.idx` pages (`shard.count * 32` raw SHA-256 digests) for partial-range integrity checks
  const indexCache = new Map<string, Promise<Uint8Array>>();
  const loadVerifiedIndex = (idxKey: string, count: number, expectedHex: string, sig?: AbortSignal): Promise<Uint8Array> => {
    const cacheKey = `${idxKey}:${count}:${expectedHex}`;
    let hit = indexCache.get(cacheKey);
    if (!hit) {
      const expectedBytes = count * 32;
      hit = (async () => {
        const idxObj = await store.get(idxKey, undefined, expectedBytes, sig);
        if (!idxObj || idxObj.bytes.byteLength !== expectedBytes || sha256Hex(idxObj.bytes) !== expectedHex) {
          throw new Error(`Map-data shard index missing or corrupt: ${idxKey}`);
        }
        return idxObj.bytes;
      })();
      indexCache.set(cacheKey, hit);
    }
    return hit;
  };

  const provider: MapDataChunkProvider = {
    async readFrame(frameId, sig) {
      const ref = frameRefs.get(frameId);
      if (!ref) throw new Error(`Unknown map frame: ${frameId}`);
      const obj = await store.get(`${prefix}/map-data/${frameId}.json`, undefined, ref.bytes, sig);
      if (!obj || obj.bytes.byteLength !== ref.bytes || sha256Hex(obj.bytes) !== ref.sha256) {
        throw new Error(`Map frame missing or corrupt: ${frameId}`);
      }
      const descriptor = parseWindFrame(obj.bytes);
      if (descriptor.frame !== frameId) {
        throw new Error(`Map frame id mismatch: expected ${frameId}, got ${descriptor.frame}`);
      }
      assertWindFrameLayout(descriptor, { native: native.grid, fine: fine.grid });
      return descriptor;
    },
    async readSpans(frame: WindFrame, kind, shards, chunkBytes, spans: readonly ChunkSpan[], sig) {
      const out = new Map<number, Uint8Array>();
      if (!spans.length) return out;
      if (!frameRefs.has(frame.frame)) throw new Error(`Unknown map frame: ${frame.frame}`);
      const frameDir = `${prefix}/map-data/${frame.frame}`;
      await pMap(spans, async ({ start, count }) => {
        if (count < 1) throw new Error(`Invalid empty map-data chunk span for ${kind}`);
        const page = Math.floor(start / WIND_INDEX_ENTRIES);
        const shard = shards[page];
        if (!shard) throw new Error(`Missing map-data shard page ${page} for ${kind}`);
        const pageBase = page * WIND_INDEX_ENTRIES;
        const fromInPage = start - pageBase;
        if (fromInPage < 0 || fromInPage + count > shard.count) {
          throw new Error(`Out-of-bounds map-data chunk span for ${kind}-${page}`);
        }
        const byteOffset = fromInPage * chunkBytes;
        const byteLength = count * chunkBytes;
        const key = `${frameDir}/${kind}-${page}.bin`;
        const whole = byteOffset === 0 && byteLength === shard.bytes;
        const obj = await store.get(key, whole ? undefined : { offset: byteOffset, length: byteLength }, byteLength, sig);
        if (!obj || obj.bytes.byteLength !== byteLength) {
          throw new Error(`Map-data shard missing or truncated: ${key}`);
        }
        if (whole) {
          if (sha256Hex(obj.bytes) !== shard.sha256) {
            throw new Error(`Map-data shard digest mismatch: ${key}`);
          }
        } else {
          const idxBytes = await loadVerifiedIndex(`${frameDir}/${kind}-${page}.idx`, shard.count, shard.indexSha256, sig);
          for (let i = 0; i < count; i++) {
            const slice = obj.bytes.subarray(i * chunkBytes, (i + 1) * chunkBytes);
            const digest = sha256Raw(slice);
            if (!equal32(digest, idxBytes, (fromInPage + i) * 32)) {
              throw new Error(`Map-data chunk digest mismatch: ${key}#${fromInPage + i}`);
            }
          }
        }
        for (let i = 0; i < count; i++) {
          out.set(start + i, obj.bytes.subarray(i * chunkBytes, (i + 1) * chunkBytes));
        }
      }, { concurrency: 4, signal: sig });
      return out;
    }
  };

  const lattice = await buildMapDataXcLattice({
    model: manifest.model,
    buildId: manifest.buildId,
    localSolarDate: frames[0]?.validTime.slice(0, 10) ?? '1970-01-01',
    nativeGrid: native.grid,
    fineGrid: fine.grid,
    frames,
    provider,
    ...xcHazardInputs(manifest.descriptors),
    frameConcurrency: 6,
    airspace,
    capture: onRouteFrame && captureRouteFrames(onRouteFrame),
    signal
  });
  return { lattice, native };
}

/** Solve reach for all four polars, then pool hazards and unavailability over each overview and detail footprint. */
export async function buildXcFile(
  store: BuildStore,
  manifest: XcManifest,
  mapDataRef: { readonly bytes: number; readonly sha256: string },
  signal?: AbortSignal,
  airspace?: XcAirspaceIndex,
  onRouteFrame?: RouteFrameSink
): Promise<BuildXcFileOutcome> {
  signal?.throwIfAborted();
  const { lattice, native } = await readXcLattice(store, manifest, mapDataRef, signal, airspace, onRouteFrame);
  const { columns, rows, dyM, rowInvDx, wrapLongitude, covered, land, severeHazard, severeUnavailable, unavailable, daylight, frames } = lattice;
  const mapUnavail = severeUnavailable ?? unavailable;
  const F = frames.length, cells = columns * rows, totalSlots = F * cells;

  // Quantize each polar immediately so Float32/Int16 buffers are freed before solving the next polar (-2.14 GB peak RSS on GFS)
  const quantizedByPolar: QuantizedPolarPlanes[] = XC_POLARS.map(id => {
    signal?.throwIfAborted();
    const sv = solveXcGrid(lattice, XC_POLAR_PRESETS[id], { allowWindHazard: true });
    const open = new Uint8Array(totalSlots);
    const closed = new Uint8Array(totalSlots);
    const dir = new Uint8Array(totalSlots);
    for (let i = 0; i < totalSlots; i++) {
      open[i] = encodeXcKm(sv.openM[i]! / 1000);
      closed[i] = encodeXcKm(sv.triangleM[i]! / 1000);
      dir[i] = encodeXcBearing(sv.bearingDeg[i]!);
    }
    return { open, closed, dir };
  });

  // Paint active thunderstorms anywhere in daylight; paint heavy rain / extreme wind only within 50 km of flyable XC reach.
  signal?.throwIfAborted();
  const mapStorm = new Uint8Array(totalSlots);
  const mapHazard = new Uint8Array(totalSlots);
  if (severeHazard) {
    const minCode = encodeXcKm(MIN_CORRIDOR_XC_KM);
    const radR = Math.max(1, Math.round(ROUTE_HAZARD_CORRIDOR_M / Math.max(500, dyM)));
    const flyable = new Uint8Array(cells), horiz = new Uint8Array(cells), nearFly = new Uint8Array(cells);
    for (let f = 0; f < F; f++) {
      const fOff = f * cells;
      let anyRouteSevere = false, anyFly = false;
      for (let i = 0; i < cells; i++) {
        const fc = fOff + i;
        const sh = severeHazard[fc]!;
        if ((sh & XC_SEVERE_STORM) !== 0 && daylight[fc]) { mapStorm[fc] = 1; mapHazard[fc] = 1; }
        if ((sh & XC_SEVERE_ROUTE) !== 0 && daylight[fc]) anyRouteSevere = true;
        let ok = false;
        if (land[i] && daylight[fc]) {
          for (let p = 0; p < quantizedByPolar.length; p++) {
            const qp = quantizedByPolar[p]!;
            if (qp.open[fc]! >= minCode || qp.closed[fc]! >= minCode) { ok = true; break; }
          }
        }
        flyable[i] = ok ? 1 : 0;
        if (ok) anyFly = true;
      }
      if (!anyRouteSevere || !anyFly) continue;
      horiz.fill(0);
      nearFly.fill(0);
      for (let r = 0; r < rows; r++) {
        const rb = r * columns;
        const rowRadC = Math.max(1, Math.round(ROUTE_HAZARD_CORRIDOR_M * Math.abs(rowInvDx[r]!)));
        if (wrapLongitude && columns > 1) {
          if (rowRadC * 2 + 1 >= columns) {
            let rowHasFly = false;
            for (let c = 0; c < columns; c++) if (flyable[rb + c]) { rowHasFly = true; break; }
            if (rowHasFly) horiz.fill(1, rb, rb + columns);
          } else {
            let sum = 0;
            for (let k = -rowRadC; k <= rowRadC; k++) sum += flyable[rb + (((k % columns) + columns) % columns)]!;
            for (let c = 0; c < columns; c++) {
              if (sum > 0) horiz[rb + c] = 1;
              sum -= flyable[rb + (((c - rowRadC) % columns) + columns) % columns]!;
              sum += flyable[rb + ((c + rowRadC + 1) % columns)]!;
            }
          }
        } else {
          let sum = 0;
          for (let c = 0; c <= Math.min(columns - 1, rowRadC); c++) sum += flyable[rb + c]!;
          for (let c = 0; c < columns; c++) {
            if (sum > 0) horiz[rb + c] = 1;
            if (c - rowRadC >= 0) sum -= flyable[rb + c - rowRadC]!;
            if (c + rowRadC + 1 < columns) sum += flyable[rb + c + rowRadC + 1]!;
          }
        }
      }
      for (let c = 0; c < columns; c++) {
        let sum = 0;
        for (let r = 0; r <= Math.min(rows - 1, radR); r++) sum += horiz[r * columns + c]!;
        for (let r = 0; r < rows; r++) {
          if (sum > 0) nearFly[r * columns + c] = 1;
          if (r - radR >= 0) sum -= horiz[(r - radR) * columns + c]!;
          if (r + radR + 1 < rows) sum += horiz[(r + radR + 1) * columns + c]!;
        }
      }
      for (let i = 0; i < cells; i++) {
        const fc = fOff + i;
        if (daylight[fc] && (severeHazard[fc]! & XC_SEVERE_ROUTE) !== 0 && nearFly[i] === 1) mapHazard[fc] = 1;
      }
    }
  } else {
    const maxPolar = XC_POLAR_PRESETS[XC_POLARS.at(-1)!];
    for (let fc = 0; fc < totalSlots; fc++) {
      if (daylight[fc] && isHardHazard(lattice, fc, maxPolar, true)) mapHazard[fc] = 1;
    }
  }
  const frameIds = frames.map(fr => fr.id);

  const projectTile = (
    z: number, x: number, y: number, bounds: GeographicBounds, tCols: number, tRows: number, detailTiles?: readonly number[]
  ): { z: number; x: number; y: number; bytes: Uint8Array; sha256: string } | null => {
    const [west, south, east, north] = bounds;
    const tCells = tCols * tRows;
    const srcCells = new Int32Array(tCells).fill(-1);
    const fpC0 = new Int16Array(tCells), fpC1 = new Int16Array(tCells);
    const fpR0 = new Int16Array(tCells), fpR1 = new Int16Array(tCells);
    const cellFlags = new Uint8Array(tCells);
    let anyCovered = false;
    const lonSpan = east >= west ? east - west : 360 - (west - east);
    const halfDLat = 0.5 * ((north - south) / Math.max(1, tRows - 1));
    const halfDLon = 0.5 * (lonSpan / Math.max(1, tCols - 1));

    for (let tr = 0; tr < tRows; tr++) {
      const lat = north - (tr / Math.max(1, tRows - 1)) * (north - south);
      const latLo = Math.max(-89.9, lat - halfDLat), latHi = Math.min(89.9, lat + halfDLat);
      for (let tc = 0; tc < tCols; tc++) {
        const lon = normalizeLon(west + (tc / Math.max(1, tCols - 1)) * lonSpan);
        const loc = locateLatticePoint(lattice, lat, lon);
        if (loc.clipped) continue;
        const xcCell = loc.cell;
        const centerR = (xcCell / columns) | 0, centerC = xcCell - centerR * columns;

        // Compute lattice footprint `[cMin..cMax] x [rMin..rMax]` spanned by `[lat ± halfDLat, lon ± halfDLon]`
        let dcMin = 0, dcMax = 0, drMin = 0, drMax = 0;
        for (const cLat of [latLo, latHi]) {
          for (const cLon of [normalizeLon(lon - halfDLon), normalizeLon(lon + halfDLon)]) {
            const p = lattice.projectToLattice ? lattice.projectToLattice(cLat, cLon) : locateLatticePoint(lattice, cLat, cLon);
            if (!p || !Number.isFinite(p.fx) || !Number.isFinite(p.fy)) continue;
            let dfx = Math.round(p.fx) - centerC;
            if (wrapLongitude) {
              dfx = ((((dfx + columns / 2) % columns) + columns) % columns) - columns / 2;
            }
            const dfy = Math.round(p.fy) - centerR;
            if (dfx < dcMin) dcMin = dfx;
            if (dfx > dcMax) dcMax = dfx;
            if (dfy < drMin) drMin = dfy;
            if (dfy > drMax) drMax = dfy;
          }
        }
        dcMin = Math.max(-MAX_TILE_POOL_HALF_SPAN, dcMin);
        dcMax = Math.min(MAX_TILE_POOL_HALF_SPAN, dcMax);
        drMin = Math.max(-MAX_TILE_POOL_HALF_SPAN, drMin);
        drMax = Math.min(MAX_TILE_POOL_HALF_SPAN, drMax);
        const rLo = Math.max(0, centerR + drMin), rHi = Math.min(rows - 1, centerR + drMax);
        const cLo = wrapLongitude ? centerC + dcMin : Math.max(0, centerC + dcMin);
        const cHi = wrapLongitude ? centerC + dcMax : Math.min(columns - 1, centerC + dcMax);

        let anyFootprintCovered = covered[xcCell] === 1;
        if (!anyFootprintCovered) {
          for (let sr = rLo; sr <= rHi && !anyFootprintCovered; sr++) {
            for (let sc = cLo; sc <= cHi; sc++) {
              const wc = wrapLongitude ? ((sc % columns) + columns) % columns : sc;
              if (covered[sr * columns + wc]) { anyFootprintCovered = true; break; }
            }
          }
          if (!anyFootprintCovered) continue;
        }
        const ti = tr * tCols + tc;
        srcCells[ti] = xcCell;
        fpC0[ti] = cLo; fpC1[ti] = cHi;
        fpR0[ti] = rLo; fpR1[ti] = rHi;
        cellFlags[ti] = XC_CELL_COVERED | (land[xcCell] ? XC_CELL_LAND : 0);
        anyCovered = true;
      }
    }
    if (!anyCovered && z !== XC_OVERVIEW_ZOOM) return null;

    const activeFrames: number[] = [];
    for (let f = 0; f < F; f++) {
      const fOff = f * cells;
      let anyDay = false;
      for (let ti = 0; ti < tCells; ti++) {
        const sc = srcCells[ti]!;
        if (sc >= 0 && (cellFlags[ti]! & XC_CELL_COVERED) !== 0 && daylight[fOff + sc]) { anyDay = true; break; }
      }
      if (anyDay) activeFrames.push(f);
    }

    const slots = activeFrames.length * tCells, P = XC_POLARS.length;
    const frameFlags = new Uint8Array(slots);
    const openCodes = Array.from({ length: P }, () => new Uint8Array(slots));
    const closedCodes = Array.from({ length: P }, () => new Uint8Array(slots));
    const dirCodes = Array.from({ length: P }, () => new Uint8Array(slots));

    for (let a = 0; a < activeFrames.length; a++) {
      const f = activeFrames[a]!, fOff = f * cells, aOff = a * tCells;
      for (let ti = 0; ti < tCells; ti++) {
        const sc = srcCells[ti]!;
        if (sc < 0 || (cellFlags[ti]! & XC_CELL_COVERED) === 0) continue;
        const fc = fOff + sc, slot = aOff + ti;
        // Gate daylight strictly on the center cell so overview footprints never smear dusk/dawn hazards into dark cells.
        if (!daylight[fc]) continue;
        const centerCov = covered[sc] === 1;
        const centerHaz = centerCov && mapHazard[fc] === 1;
        const centerUnavail = centerCov && mapUnavail[fc] === 1;
        const rLo = fpR0[ti]!, rHi = fpR1[ti]!, cLo = fpC0[ti]!, cHi = fpC1[ti]!;
        let tileHaz = centerHaz;
        let tileUnavail = centerUnavail;
        if (!tileHaz && (rHi > rLo || cHi > cLo || !centerCov)) {
          let dayCnt = 0, hazCnt = 0, stormCnt = 0, unavCnt = 0;
          for (let sr = rLo; sr <= rHi; sr++) {
            const rowBase = fOff + sr * columns, covRow = sr * columns;
            for (let sCol = cLo; sCol <= cHi; sCol++) {
              const wc = wrapLongitude ? ((sCol % columns) + columns) % columns : sCol;
              if (!covered[covRow + wc]) continue;
              const sfc = rowBase + wc;
              if (!daylight[sfc]) continue;
              dayCnt++;
              if (mapStorm[sfc]) stormCnt++;
              if (mapHazard[sfc]) hazCnt++;
              else if (mapUnavail[sfc]) unavCnt++;
            }
          }
          if (dayCnt > 0) {
            if (stormCnt > 0 || hazCnt * 2 >= dayCnt) tileHaz = true;
            else if (unavCnt > 0) tileUnavail = true;
          }
        }

        let ff = XC_FRAME_DAYLIGHT;
        if (tileHaz) ff |= XC_FRAME_HAZARD;
        else if (tileUnavail) ff |= XC_FRAME_UNAVAILABLE;
        frameFlags[slot] = ff;

        if (!tileHaz && !tileUnavail && centerCov && land[sc]) {
          for (let p = 0; p < P; p++) {
            const qp = quantizedByPolar[p]!;
            openCodes[p]![slot] = qp.open[fc]!;
            closedCodes[p]![slot] = qp.closed[fc]!;
            dirCodes[p]![slot] = qp.dir[fc]!;
          }
        }
      }
    }

    const raw = encodeXcTile({
      model: manifest.model, buildId: manifest.buildId, z, x, y, bounds,
      columns: tCols, rows: tRows, frames: frameIds, activeFrames, polars: XC_POLARS,
      ...(detailTiles !== undefined ? { detailTiles } : {}),
      cellFlags, frameFlags, openCodes, closedCodes, dirCodes
    } satisfies XcTile);
    const compressed = deflateRawSync(raw, { level: 6 });
    return { z, x, y, bytes: compressed, sha256: sha256Hex(compressed) };
  };

  const [mWest, mSouth, mEast, mNorth] = manifest.descriptors.bounds;
  const ovBounds: GeographicBounds = [
    native.grid.wrapLongitude ? -180 : mWest,
    Math.max(-85, mSouth),
    native.grid.wrapLongitude ? 180 : mEast,
    Math.min(85, mNorth)
  ];
  const steppedTiles: SteppedXcTile[] = [];
  const projectFittedTile = (
    z: number, x: number, y: number, bounds: GeographicBounds, baseCols: number, baseRows: number, detailTiles?: readonly number[]
  ) => {
    let built: ReturnType<typeof projectTile> = null;
    let prevCols = 0, prevRows = 0;
    for (let i = 0; i < TILE_STEP_SCALES.length; i++) {
      const scale = TILE_STEP_SCALES[i]!;
      const cols = Math.max(2, Math.round(baseCols * scale));
      const rows = Math.max(2, Math.round(baseRows * scale));
      if (cols === prevCols && rows === prevRows) continue;
      prevCols = cols;
      prevRows = rows;
      if (i > 0) signal?.throwIfAborted();
      built = projectTile(z, x, y, bounds, cols, rows, detailTiles);
      if (!built) return null;
      if (built.bytes.length <= XC_TILE_BYTES) {
        if (i > 0) steppedTiles.push({ tile: `${z}/${x}/${y}`, columns: cols, rows, bytes: built.bytes.length });
        return built;
      }
    }
    return built;
  };

  const needDetail = columns > OVERVIEW_MAX_SIDE || rows > OVERVIEW_MAX_SIDE;
  const detailEncoded: { z: number; x: number; y: number; bytes: Uint8Array; sha256: string }[] = [];
  if (needDetail) {
    const nTiles = 2 ** XC_DETAIL_ZOOM;
    const tSide = lattice.dxM >= 15_000 ? 48 : DETAIL_SIDE;
    for (let tx = 0; tx < nTiles; tx++) {
      for (let ty = 0; ty < nTiles; ty++) {
        signal?.throwIfAborted();
        const tb = xcTileBounds(XC_DETAIL_ZOOM, tx, ty);
        if (!boundsOverlap(ovBounds, tb)) continue;
        const built = projectFittedTile(XC_DETAIL_ZOOM, tx, ty, tb, tSide, tSide);
        if (built) detailEncoded.push(built);
      }
    }
  }

  signal?.throwIfAborted();

  const ovLonSpan = ovBounds[2] >= ovBounds[0] ? ovBounds[2] - ovBounds[0] : 360 - (ovBounds[0] - ovBounds[2]);
  const ovLatSpan = Math.max(0.5, ovBounds[3] - ovBounds[1]);
  const aspect = Math.max(0.35, Math.min(3.0, ovLonSpan / ovLatSpan));
  const ovCols = Math.min(OVERVIEW_MAX_SIDE, Math.max(16, columns <= OVERVIEW_MAX_SIDE ? columns : Math.round(OVERVIEW_MAX_SIDE * (aspect >= 1 ? 1 : aspect))));
  const ovRows = Math.min(OVERVIEW_MAX_SIDE, Math.max(16, rows <= OVERVIEW_MAX_SIDE ? rows : Math.round(OVERVIEW_MAX_SIDE / (aspect >= 1 ? aspect : 1))));
  const detailAddrs = detailEncoded.map(t => (t.x << 8) | t.y);
  const overviewTile = projectFittedTile(XC_OVERVIEW_ZOOM, 0, 0, ovBounds, ovCols, ovRows, detailAddrs)!;

  const allTiles = [overviewTile, ...detailEncoded];
  const encodedFile = encodeXcFile({ model: manifest.model, buildId: manifest.buildId, frames: frameIds, polars: XC_POLARS }, allTiles);
  let largest = overviewTile;
  for (const tile of detailEncoded) {
    if (tile.bytes.length > largest.bytes.length) largest = tile;
  }
  return {
    bytes: encodedFile,
    tiles: allTiles.length,
    detailTiles: detailEncoded.length,
    frames: F,
    largestTile: largest.bytes.length,
    largestTileId: `${largest.z}/${largest.x}/${largest.y}`,
    ...(steppedTiles.length > 0 ? { steppedTiles } : {})
  };
}
