import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID,
  type ForecastSurfaceV5, type ManifestV5
} from '@av/contracts';
import {
  encodeLift, encodeOverviewMode, FIELD_CELL_BYTES, FIELD_CHUNK_BYTES, FIELD_ENCODINGS,
  FIELD_TILE_SIZE, fieldKind, fieldLevelOffsets, fieldStrides, LIFT_OVERVIEW_CELL_BYTES,
  liftOverviewLayout, liftOverviewStrides, OVERVIEW_TERRAIN_ENCODING, OVERVIEW_TERRAIN_FIELD,
  overviewStrides, PRECIP_STORM_SHIFT, toBytePlanes, WIND_FINE_CELL_BYTES,
  WIND_OVERVIEW_MODES, parseWindFrame, windFrameLayout, windLayout, windOverviewLayout
} from '@av/contracts/wind-data';
import {
  decodeXcKm, decodeXcTile, parseXcFile, XC_DETAIL_ZOOM, XC_FRAME_DAYLIGHT, XC_FRAME_HAZARD,
  XC_FRAME_UNAVAILABLE, XC_OVERVIEW_ZOOM, XC_TILE_BYTES
} from '@av/contracts/xc-file';
import { createXcAirspaceIndex, solveXcGrid, suggestXcRoutes } from '@av/xc';
import type { BuildStore } from './build-reader.js';
import { buildXcFile, readXcLattice } from './xc-file.js';

vi.mock('@av/xc', async importOriginal => {
  const actual = await importOriginal<typeof import('@av/xc')>();
  return { ...actual, solveXcGrid: vi.fn(actual.solveXcGrid) };
});

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const encJson = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

interface CellOverride {
  readonly liftMsl?: number;
  readonly liftAgl?: number;
  readonly liftStatus?: number;
  readonly wStar?: number;
  readonly windU?: number;
  readonly windV?: number;
  readonly precip?: number;
  readonly precipFlags?: number;
  readonly gustMps?: number;
  readonly gustStatus?: number;
  readonly starStatus?: number;
  readonly cape?: number;
  readonly capeStatus?: number;
}

function buildSyntheticStore(opts: {
  readonly width: number;
  readonly height: number;
  readonly lat0: number;
  readonly lon0: number;
  readonly dLat: number;
  readonly dLon: number;
  readonly wrapLongitude?: boolean;
  readonly reuseFrameShards?: boolean;
  readonly frameTimes: readonly string[];
  readonly cellAt: (frameIdx: number, x: number, y: number) => CellOverride;
}) {
  const { width, height, lat0, lon0, dLat, dLon, wrapLongitude = false, reuseFrameShards = false, frameTimes, cellAt } = opts;
  const model = 'test-xc';
  const buildId = '20260715T060000Z-00000000-0000-0000-0000-000000000001';
  const prefix = `builds/${model}/${buildId}`;
  const bounds: [number, number, number, number] = [
    wrapLongitude ? -180 : lon0,
    Math.min(lat0, lat0 + (height - 1) * dLat),
    wrapLongitude ? 180 : lon0 + (width - 1) * dLon,
    Math.max(lat0, lat0 + (height - 1) * dLat)
  ];
  const grid = {
    kind: 'regular-latlon' as const,
    width, height,
    lat0, lon0,
    dy: dLat, dx: dLon,
    earthRadiusM: 6_371_229,
    wrapLongitude
  };
  const nativeSurface = { kind: 'native', grid } as unknown as ForecastSurfaceV5;
  const fineSurface = { kind: 'fine', grid } as unknown as ForecastSurfaceV5;
  const frames = frameTimes.map((validTime, i) => ({
    id: `f${String(i + 1).padStart(3, '0')}`,
    validTime,
    intervalStart: new Date(Date.parse(validTime) - 3_600_000).toISOString(),
    intervalEnd: validTime
  }));
  const manifest = {
    version: 5,
    model,
    buildId,
    cycle: '2026-07-15T06:00:00Z',
    generatedAt: '2026-07-15T06:30:00Z',
    expiresAt: '2026-07-17T06:00:00Z',
    frames,
    surfaces: [nativeSurface, fineSurface],
    descriptors: {
      bounds,
      layers: {
        'star-rating': { methodId: 'star-rating-v19' },
        'cape-jkg': { methodId: 'cape-v1' }
      },
      methods: { 'star-rating-v19': { parameters: { gustHazardKmh: 50 } } }
    }
  } as unknown as ManifestV5;

  const objects = new Map<string, Uint8Array>();
  const putShard = (key: string, chunks: Uint8Array[]) => {
    const total = chunks.reduce((s, c) => s + c.length, 0);
    const buf = new Uint8Array(total);
    const idxBuf = new Uint8Array(chunks.length * 32);
    let off = 0;
    chunks.forEach((c, i) => {
      buf.set(c, off);
      off += c.length;
      idxBuf.set(createHash('sha256').update(c).digest(), i * 32);
    });
    objects.set(key, buf);
    objects.set(key.replace(/\.bin$/, '.idx'), idxBuf);
    return [{ sha256: sha(buf), bytes: buf.length, indexSha256: sha(idxBuf), count: chunks.length }];
  };

  const lStrides = liftOverviewStrides(grid);
  const oStrides = overviewStrides(grid);
  const fStrides = fieldStrides(grid);
  const fLevels = fStrides.map(stride => ({ stride }));
  const fChunkTotal = fieldLevelOffsets(grid, fLevels).at(-1)!;
  const wLay = windLayout(width, height, 16, 1);

  let cachedFrame0: {
    shards: Map<string, Uint8Array>;
    wind: ReturnType<typeof putShard>;
    fine: ReturnType<typeof putShard>;
    overview: { stride: number; shards: ReturnType<typeof putShard> }[];
    lift: { stride: number; shards: ReturnType<typeof putShard> }[];
    fields: { layer: string; scale: number; offset: number; levels: typeof fLevels; shards: ReturnType<typeof putShard> }[];
  } | undefined;

  const frameRefs = frames.map((fr, fIdx) => {
    const dir = `${prefix}/map-data/${fr.id}`;
    if (reuseFrameShards && cachedFrame0) {
      for (const [rel, buf] of cachedFrame0.shards) objects.set(`${dir}/${rel}`, buf);
      const descBytes = encJson({
        version: 6, frame: fr.id, levels: 1, tileSize: 16, fineTileSize: 64,
        wind: cachedFrame0.wind, fine: cachedFrame0.fine, overview: cachedFrame0.overview,
        lift: cachedFrame0.lift, fields: cachedFrame0.fields
      });
      objects.set(`${dir}.json`, descBytes);
      return { id: fr.id, sha256: sha(descBytes), bytes: descBytes.length };
    }
    const windShards = putShard(`${dir}/wind-0.bin`, Array.from({ length: wLay.count }, () => new Uint8Array(wLay.chunkBytes)));
    const fineCount = Math.ceil(width / 64) * Math.ceil(height / 64);
    const fineShards = putShard(`${dir}/fine-0.bin`, Array.from({ length: fineCount }, () => new Uint8Array(64 * 64 * WIND_FINE_CELL_BYTES)));

    const lift = lStrides.map(stride => {
      const lay = liftOverviewLayout(grid, stride);
      const cols = Math.ceil(lay.width / 32);
      const chunks = Array.from({ length: lay.total }, (_, slot) => {
        const tx = slot % cols, ty = (slot / cols) | 0;
        const raw = new Uint8Array(32 * 32 * LIFT_OVERVIEW_CELL_BYTES), dv = new DataView(raw.buffer);
        for (let py = 0; py < 32; py++) {
          for (let px = 0; px < 32; px++) {
            const x = Math.min(width - 1, (tx * 32 + px) * stride);
            const y = Math.min(height - 1, (ty * 32 + py) * stride);
            const ov = cellAt(fIdx, x, y);
            const p = (py * 32 + px) * LIFT_OVERVIEW_CELL_BYTES;
            dv.setUint16(p, encodeLift(ov.liftMsl ?? 2600), true);
            dv.setUint16(p + 2, encodeLift(ov.liftAgl ?? 2000), true);
            const st = ov.liftStatus ?? STATUS_VALID;
            dv.setUint8(p + 4, st);
            dv.setUint8(p + 5, st);
          }
        }
        return toBytePlanes(raw, LIFT_OVERVIEW_CELL_BYTES);
      });
      return { stride, shards: putShard(`${dir}/lift-${stride}-0.bin`, chunks) };
    });

    const overview = oStrides.map(stride => {
      const lay = windOverviewLayout(grid, stride);
      const cols = Math.ceil(lay.width / 32);
      const chunks: Uint8Array[] = [];
      for (let mode = 0; mode < WIND_OVERVIEW_MODES; mode++) {
        for (let t = 0; t < lay.tiles; t++) {
          const tx = t % cols, ty = (t / cols) | 0;
          const u = new Float32Array(1024), v = new Float32Array(1024), st = new Uint8Array(1024);
          for (let py = 0; py < 32; py++) {
            for (let px = 0; px < 32; px++) {
              const x = Math.min(width - 1, (tx * 32 + px) * stride);
              const y = Math.min(height - 1, (ty * 32 + py) * stride);
              const ov = cellAt(fIdx, x, y);
              const idx = py * 32 + px;
              u[idx] = ov.windU ?? 2;
              v[idx] = ov.windV ?? 0;
              st[idx] = STATUS_VALID;
            }
          }
          chunks.push(encodeOverviewMode(u, v, st));
        }
      }
      return { stride, shards: putShard(`${dir}/overview-${stride}-0.bin`, chunks) };
    });

    const makeField = (
      layer: string,
      scale: number,
      offset: number,
      sample: (ov: CellOverride) => [number, number]
    ) => {
      const chunks: Uint8Array[] = Array.from({ length: fChunkTotal }, () => new Uint8Array(FIELD_CHUNK_BYTES));
      const offsets = fieldLevelOffsets(grid, fLevels);
      fLevels.forEach((lvl, li) => {
        const layCols = Math.ceil(Math.ceil(width / lvl.stride) / FIELD_TILE_SIZE);
        const count = offsets[li + 1]! - offsets[li]!;
        for (let slot = 0; slot < count; slot++) {
          const tx = slot % layCols, ty = (slot / layCols) | 0;
          const raw = new Uint8Array(FIELD_CHUNK_BYTES), dv = new DataView(raw.buffer);
          for (let py = 0; py < FIELD_TILE_SIZE; py++) {
            for (let px = 0; px < FIELD_TILE_SIZE; px++) {
              const x = Math.min(width - 1, (tx * FIELD_TILE_SIZE + px) * lvl.stride);
              const y = Math.min(height - 1, (ty * FIELD_TILE_SIZE + py) * lvl.stride);
              const [val, fl] = sample(cellAt(fIdx, x, y));
              const pos = (py * FIELD_TILE_SIZE + px) * FIELD_CELL_BYTES;
              dv.setUint16(pos, Math.max(0, Math.min(65535, Math.round(val * scale) + offset)), true);
              dv.setUint8(pos + 2, fl);
            }
          }
          chunks[offsets[li]! + slot] = toBytePlanes(raw, FIELD_CELL_BYTES);
        }
      });
      return { layer, scale, offset, levels: fLevels, shards: putShard(`${dir}/${fieldKind(layer)}-0.bin`, chunks) };
    };

    const fields = [
      makeField(OVERVIEW_TERRAIN_FIELD, OVERVIEW_TERRAIN_ENCODING.scale, OVERVIEW_TERRAIN_ENCODING.offset, () => [600, STATUS_VALID]),
      makeField('thermal-velocity', FIELD_ENCODINGS['thermal-velocity']!.scale, FIELD_ENCODINGS['thermal-velocity']!.offset, ov => [ov.wStar ?? 2.4, STATUS_VALID]),
      makeField('surface-lcl-msl', FIELD_ENCODINGS['surface-lcl-msl']!.scale, FIELD_ENCODINGS['surface-lcl-msl']!.offset, () => [3200, STATUS_VALID]),
      makeField('star-rating', FIELD_ENCODINGS['star-rating']!.scale, FIELD_ENCODINGS['star-rating']!.offset, ov => [ov.starStatus === STATUS_NO_LIFT ? 0 : 4, ov.starStatus ?? STATUS_VALID]),
      makeField('precip-rate', FIELD_ENCODINGS['precip-rate']!.scale, FIELD_ENCODINGS['precip-rate']!.offset, ov => [ov.precip ?? 0, ov.precipFlags ?? STATUS_VALID]),
      makeField('wind-gust-10m', FIELD_ENCODINGS['wind-gust-10m']!.scale, FIELD_ENCODINGS['wind-gust-10m']!.offset, ov => [ov.gustMps ?? 5, ov.gustStatus ?? STATUS_VALID]),
      makeField('cape-jkg', FIELD_ENCODINGS['cape-jkg']!.scale, FIELD_ENCODINGS['cape-jkg']!.offset, ov => [ov.cape ?? 250, ov.capeStatus ?? STATUS_VALID])
    ];

    const descBytes = encJson({ version: 6, frame: fr.id, levels: 1, tileSize: 16, fineTileSize: 64, wind: windShards, fine: fineShards, overview, lift, fields });
    objects.set(`${dir}.json`, descBytes);
    if (reuseFrameShards && fIdx === 0) {
      const shards = new Map<string, Uint8Array>();
      const dirPrefix = `${dir}/`;
      for (const [k, v] of objects) if (k.startsWith(dirPrefix)) shards.set(k.slice(dirPrefix.length), v);
      cachedFrame0 = { shards, wind: windShards, fine: fineShards, overview, lift, fields };
    }
    return { id: fr.id, sha256: sha(descBytes), bytes: descBytes.length };
  });

  const layoutBytes = encJson(windFrameLayout(parseWindFrame(objects.get(`${prefix}/map-data/${frameRefs[0]!.id}.json`)!)));
  objects.set(`${prefix}/map-data/layout.json`, layoutBytes);
  const rootBytes = encJson({ version: 1, model, buildId, frames: frameRefs, layout: { sha256: sha(layoutBytes), bytes: layoutBytes.length } });
  const mapDataRef = { sha256: sha(rootBytes), bytes: rootBytes.length };
  objects.set(`${prefix}/map-data.json`, rootBytes);

  const store: BuildStore = {
    async get(key, range) {
      const b = objects.get(key);
      if (!b) return null;
      const bytes = range ? b.subarray(range.offset, range.offset + range.length) : b;
      return { bytes, etag: sha(b) };
    },
    async head(key) {
      const b = objects.get(key);
      return b ? { size: b.length, etag: sha(b) } : null;
    }
  };
  return { store, manifest, mapDataRef };
}

describe('buildXcFile hazard refinement, corridor gating, and daylight invariants', () => {
  it('paints active storms anywhere in daylight, corridor-gates severe gusts/rain within 50 km of flyable XC, preserves missingness, and omits night hazards', async () => {
    // 24x8 grid at ~46°N, dLon = 0.2° (~15.5 km), dLat = -0.15° (~16.7 km).
    // Frame 0: 12:00Z (daylight in Europe). Frame 1: 01:00Z (night in Europe, even with storm/gust!).
    // Columns 0..6: flyable XC corridor (w* = 2.6).
    // Column 8 (~31 km east of col 6, inside 50 km corridor): severe gust 72 km/h (20 m/s) -> MUST hatch!
    // Column 16 (~155 km east of col 6, far outside 50 km corridor): severe gust 72 km/h (20 m/s) in dead air -> MUST NOT hatch!
    // Column 19 (far outside 50 km corridor, dead air): active storm (PRECIP_STORM_SHIFT = 1) -> MUST hatch!
    // Column 21 (dead air): missing gust input + star hazard -> MUST emit XC_FRAME_UNAVAILABLE with zeroed openCodes!
    // Column 23 (dead air): sub-severe rain 1.5 mm/h + 52 km/h gust -> MUST NOT hatch!
    const { store, manifest, mapDataRef } = buildSyntheticStore({
      width: 24, height: 8, lat0: 47.0, lon0: 5.0, dLat: -0.15, dLon: 0.2,
      frameTimes: ['2026-07-15T12:00:00Z', '2026-07-16T01:00:00Z'],
      cellAt: (_f, x) => {
        if (x <= 6) return { wStar: 2.6, liftMsl: 2800, liftAgl: 2200 };
        if (x === 8) return { wStar: 0, liftAgl: 0, liftStatus: STATUS_NO_LIFT, gustMps: 20 };
        if (x === 16) return { wStar: 0, liftAgl: 0, liftStatus: STATUS_NO_LIFT, gustMps: 20 };
        if (x === 19) return { wStar: 0, liftAgl: 0, liftStatus: STATUS_NO_LIFT, precip: 5, precipFlags: STATUS_VALID | (1 << PRECIP_STORM_SHIFT) };
        if (x === 21) return { wStar: 0, liftAgl: 0, liftStatus: STATUS_NO_LIFT, gustStatus: STATUS_UNAVAILABLE, starStatus: STATUS_NO_LIFT };
        if (x === 23) return { wStar: 0, liftAgl: 0, liftStatus: STATUS_NO_LIFT, precip: 1.5, gustMps: 14.4 };
        return { wStar: 0, liftAgl: 0, liftStatus: STATUS_NO_LIFT };
      }
    });

    const built = await buildXcFile(store, manifest, mapDataRef);
    const index = parseXcFile(built.bytes);
    const ovEntry = index.tile(XC_OVERVIEW_ZOOM, 0, 0)!;
    const tile = await decodeXcTile(built.bytes.subarray(ovEntry.offset, ovEntry.offset + ovEntry.bytes));

    // Night frame (f002 at 01:00Z) has zero daylight across Europe -> omitted from activeFrames!
    expect(tile.activeFrames).toEqual([0]);
    const midRow = tile.rows >> 1;
    const flagAtCol = (c: number) => tile.frameFlags[midRow * tile.columns + c]!;
    const openAtCol = (c: number) => tile.openCodes[1]![midRow * tile.columns + c]!;

    // Corridor severe gust (col 8, ~31 km from flyable col 6) hatches; distant dead-air gust (col 16) does not.
    expect(flagAtCol(8) & (XC_FRAME_DAYLIGHT | XC_FRAME_HAZARD)).toBe(XC_FRAME_DAYLIGHT | XC_FRAME_HAZARD);
    expect(openAtCol(8)).toBe(0);
    expect(flagAtCol(16) & XC_FRAME_HAZARD).toBe(0);

    // Active storm (col 19) hatches anywhere in daylight, even far outside the flyable corridor.
    expect(flagAtCol(19) & XC_FRAME_HAZARD).toBe(XC_FRAME_HAZARD);
    expect(openAtCol(19)).toBe(0);

    // Missing severe input (col 21) reports XC_FRAME_UNAVAILABLE with zeroed reach, never verified calm 0.
    expect(flagAtCol(21) & XC_FRAME_UNAVAILABLE).toBe(XC_FRAME_UNAVAILABLE);
    expect(openAtCol(21)).toBe(0);

    // Sub-severe rain/gust (col 23: 1.5 mm/h, 52 km/h) stays unhatched.
    expect(flagAtCol(23) & XC_FRAME_HAZARD).toBe(0);
  });

  it('wraps the 50 km corridor cleanly across the dateline on wrapLongitude grids and respects high-latitude rowInvDx', async () => {
    // 16-column global ring at 65°N where 1 col = 22.5° (~1058 km -> rowRadC = 1; at 65°N rowInvDx is ~2.36x equator).
    // Even smaller ring: 8 columns wrapping with flyable air at col 0 and severe gust at col 7 (dateline neighbor!).
    // Using dLon = 0.25° on a narrow wrapping test band? `wrapLongitude` requires full 360°, so use 720? Too big;
    // instead test `2 * rowRadC + 1 >= columns` and dateline adjacency on a 4-column high-latitude ring (85°N, circumference ~3490 km).
    const { store, manifest, mapDataRef } = buildSyntheticStore({
      width: 4, height: 3, lat0: 85.0, lon0: -180, dLat: -0.5, dLon: 90, wrapLongitude: true,
      // Flight ends at the last frame (#2323), so the flying hour needs a frame after it.
      frameTimes: ['2026-07-15T12:00:00Z', '2026-07-15T13:00:00Z'],
      cellAt: (_f, x) => {
        // Col 0 is flyable; col 3 is immediately west across the dateline with severe 72 km/h gust.
        if (x === 0) return { wStar: 2.6, liftMsl: 2800, liftAgl: 2200 };
        if (x === 3) return { wStar: 0, liftAgl: 0, liftStatus: STATUS_NO_LIFT, gustMps: 20 };
        return { wStar: 0, liftAgl: 0, liftStatus: STATUS_NO_LIFT };
      }
    });
    const built = await buildXcFile(store, manifest, mapDataRef);
    const index = parseXcFile(built.bytes);
    const ovEntry = index.tile(XC_OVERVIEW_ZOOM, 0, 0)!;
    const tile = await decodeXcTile(built.bytes.subarray(ovEntry.offset, ovEntry.offset + ovEntry.bytes));
    // Tile overview stretches 4 cols to >= 16 cols; find rightmost column (near +180° / col 3).
    const midRow = tile.rows >> 1;
    let hazCols = 0;
    for (let c = 0; c < tile.columns; c++) {
      if (tile.frameFlags[midRow * tile.columns + c]! & XC_FRAME_HAZARD) hazCols++;
    }
    // Flyable col 0 dilated across the dateline reaches col 3 so severe gust hatches.
    expect(hazCols).toBeGreaterThan(0);
  });

  it('keeps overview terminator strict (zero night bleed) while preserving pooled storms without bloating sparse gusts', async () => {
    // 240x4 grid spanning lon -60..+59.5° (dLon = 0.5° -> ~39 km at 45°N, xcStride = 1, > OVERVIEW_MAX_SIDE = 180 so overview pools!).
    // At 2026-07-15T06:00:00Z, solar terminator sits near lon ~ -15° (x ~ 90): west is dark, east is sunlit.
    // Every dark cell carries an active storm + 72 km/h gust -> MUST stay dark with zero XC_FRAME_DAYLIGHT / XC_FRAME_HAZARD.
    // In sunlit east (x = 120..239): flyable corridor everywhere except:
    // - x = 180: single 1-cell active storm -> overview footprint pooling MUST preserve XC_FRAME_HAZARD (stormCnt > 0).
    // - x = 210: single 1-cell severe gust -> center tile pixel at x=210 hatches, while adjacent non-gust pooled neighbors stay clean.
    const { store, manifest, mapDataRef } = buildSyntheticStore({
      width: 240, height: 4, lat0: 46.0, lon0: -60.0, dLat: -0.2, dLon: 0.5,
      frameTimes: ['2026-07-15T06:00:00Z'],
      cellAt: (_f, x) => {
        if (x < 100) return { wStar: 0, liftAgl: 0, liftStatus: STATUS_NO_LIFT, precip: 8, precipFlags: STATUS_VALID | (1 << PRECIP_STORM_SHIFT), gustMps: 22 };
        if (x === 180) return { wStar: 0, liftAgl: 0, liftStatus: STATUS_NO_LIFT, precip: 8, precipFlags: STATUS_VALID | (1 << PRECIP_STORM_SHIFT) };
        if (x === 210) return { wStar: 0, liftAgl: 0, liftStatus: STATUS_NO_LIFT, gustMps: 20 };
        return { wStar: 2.6, liftMsl: 2800, liftAgl: 2200 };
      }
    });

    const built = await buildXcFile(store, manifest, mapDataRef);
    const index = parseXcFile(built.bytes);
    const ovEntry = index.tile(XC_OVERVIEW_ZOOM, 0, 0)!;
    const tile = await decodeXcTile(built.bytes.subarray(ovEntry.offset, ovEntry.offset + ovEntry.bytes));
    expect(tile.columns).toBe(180);

    const midRow = tile.rows >> 1;
    // Every overview pixel west of lon -25° (deep night) must have neither DAYLIGHT nor HAZARD.
    const [w, , e] = tile.bounds;
    let darkChecked = 0, stormHits = 0, gustHits = 0;
    for (let c = 0; c < tile.columns; c++) {
      const lon = w + (c / (tile.columns - 1)) * (e - w);
      const ff = tile.frameFlags[midRow * tile.columns + c]!;
      if (lon < -25) {
        darkChecked++;
        expect(ff & (XC_FRAME_DAYLIGHT | XC_FRAME_HAZARD)).toBe(0);
      }
      if (lon >= 29 && lon <= 31 && (ff & XC_FRAME_HAZARD)) stormHits++;
      if (lon >= 43 && lon <= 47 && (ff & XC_FRAME_HAZARD)) gustHits++;
    }
    expect(darkChecked).toBeGreaterThan(20);
    // Isolated storm at lon +30° (x = 180) is preserved on overview tile.
    expect(stormHits).toBeGreaterThanOrEqual(1);
    // Isolated 1-cell gust at lon +45° (x = 210) stays localized (does not smear across a wide swath).
    expect(gustHits).toBeLessThanOrEqual(2);
  });

  it('aborts promptly on AbortSignal before reads, between polar solves, and across detail tiles (#1681)', async () => {
    const { store, manifest, mapDataRef } = buildSyntheticStore({
      width: 12, height: 6, lat0: 46.5, lon0: 6.0, dLat: -0.15, dLon: 0.2,
      frameTimes: ['2026-07-15T12:00:00Z'],
      cellAt: () => ({ wStar: 2.2, liftMsl: 2600, liftAgl: 2000 })
    });

    // 1. Pre-aborted signal fails immediately with zero store reads
    let reads = 0;
    const countingStore: BuildStore = {
      async get(key, range, maxBytes, sig) { reads++; return store.get(key, range, maxBytes, sig); },
      async head(key, sig) { return store.head(key, sig); }
    };
    const preAborted = new AbortController();
    preAborted.abort(new Error('pre-aborted'));
    await expect(buildXcFile(countingStore, manifest, mapDataRef, preAborted.signal)).rejects.toThrow('pre-aborted');
    expect(reads).toBe(0);

    // 2. Abort triggered during polar 0 solve stops before subsequent polars finish
    const midPolar = new AbortController();
    let airProbes = 0;
    const abortingAirspace = {
      ...createXcAirspaceIndex(new Map()),
      maxAltitudeM() {
        airProbes++;
        if (airProbes === 1) midPolar.abort(new Error('abort-mid-polars'));
        return Infinity;
      }
    };
    await expect(buildXcFile(store, manifest, mapDataRef, midPolar.signal, abortingAirspace)).rejects.toThrow('abort-mid-polars');
    // Only polar 0 ran (1 lattice grid pass of 72 cells), not all 4 polars (288 calls)
    expect(airProbes).toBeLessThan(12 * 6 * 2);

    // 3. Bullet 4b dropped: a single unavailable fringe cell in overview pooling STILL marks XC_FRAME_UNAVAILABLE
    const { store: poolStore, manifest: poolManifest, mapDataRef: poolRef } = buildSyntheticStore({
      width: 240, height: 4, lat0: 46.0, lon0: 0.0, dLat: -0.2, dLon: 0.2,
      frameTimes: ['2026-07-15T12:00:00Z'],
      cellAt: (_f, x) => x === 120
        ? { wStar: 2.2, liftMsl: 2600, liftAgl: 2000, gustStatus: STATUS_UNAVAILABLE }
        : { wStar: 2.2, liftMsl: 2600, liftAgl: 2000 }
    });
    const built = await buildXcFile(poolStore, poolManifest, poolRef);
    const idx = parseXcFile(built.bytes);
    const ov = idx.tile(XC_OVERVIEW_ZOOM, 0, 0)!;
    const tile = await decodeXcTile(built.bytes.subarray(ov.offset, ov.offset + ov.bytes));
    let unavPixels = 0;
    for (let i = 0; i < tile.frameFlags.length; i++) {
      if ((tile.frameFlags[i]! & XC_FRAME_UNAVAILABLE) !== 0) unavPixels++;
    }
    expect(unavPixels).toBeGreaterThan(0);
  });

  it('aligns archive xc/v1 reach with /route-estimate on flyable windOnlyHazard cells and blocks aloft gales (#1597)', async () => {
    // 22x8 grid at ~46°N, dLon = 0.15° (~11.6 km), dLat = -0.12° (~13.3 km), 4 daylight hours.
    // Wind overview pyramid uses stride = 2, so column boundaries align on even x:
    // - Cols 0..7: flyable windOnlyHazard corridor (45 km/h aloft, 52 km/h 10 m gust -> hazard=1, windOnlyHazard=1, severeHazard=0).
    // - Cols 8..9: 56 km/h aloft + 52 km/h gust (windOnlyHazard=1 -> blocked for pg-club > 54 km/h, flyable for pg-sport <= 58.5 km/h).
    // - Cols 10..15: 65 km/h aloft + calm 10 m gust (18 km/h) -> windOnlyHazard=1, severeHazard=0 -> blocked for pg-club/pg-sport/pg-comp, flyable for hang-glider (<= 75 km/h).
    // - Cols 16..21: 85 km/h aloft gale + calm 10 m gust (18 km/h) -> 0 km for all polars + XC_FRAME_HAZARD near corridor.
    const { store, manifest, mapDataRef } = buildSyntheticStore({
      width: 22, height: 8, lat0: 47.0, lon0: 5.0, dLat: -0.12, dLon: 0.15,
      frameTimes: ['2026-07-15T10:00:00Z', '2026-07-15T11:00:00Z', '2026-07-15T12:00:00Z', '2026-07-15T13:00:00Z'],
      cellAt: (_f, x) => {
        if (x <= 7) return { wStar: 2.5, liftMsl: 2800, liftAgl: 2200, windU: 45 / 3.6, windV: 0, gustMps: 52 / 3.6 };
        if (x <= 9) return { wStar: 2.5, liftMsl: 2800, liftAgl: 2200, windU: 56 / 3.6, windV: 0, gustMps: 52 / 3.6 };
        if (x <= 15) return { wStar: 2.5, liftMsl: 2800, liftAgl: 2200, windU: 65 / 3.6, windV: 0, gustMps: 5 };
        return { wStar: 2.5, liftMsl: 2800, liftAgl: 2200, windU: 85 / 3.6, windV: 0, gustMps: 5 };
      }
    });

    const built = await buildXcFile(store, manifest, mapDataRef);
    const { lattice } = await readXcLattice(store, manifest, mapDataRef);
    const idx = parseXcFile(built.bytes);
    const ov = idx.tile(XC_OVERVIEW_ZOOM, 0, 0)!;
    const tile = await decodeXcTile(built.bytes.subarray(ov.offset, ov.offset + ov.bytes));
    const midRow = tile.rows >> 1;
    const slotAt = (col: number) => midRow * tile.columns + col; // activeFrame 0 (10:00Z)

    // Flyable windOnlyHazard cell (col 2, 45 km/h aloft): positive reach on archive tile (no XC_FRAME_HAZARD) matching /route-estimate
    expect(tile.frameFlags[slotAt(2)]! & XC_FRAME_HAZARD).toBe(0);
    for (let p = 0; p < tile.polars.length; p++) {
      expect(decodeXcKm(tile.openCodes[p]![slotAt(2)]!)).toBeGreaterThan(20);
    }
    const latRow = lattice.rows >> 1;
    const cell45 = latRow * lattice.columns + 2;
    const est45 = suggestXcRoutes(lattice, { lat: lattice.lats[cell45]!, lon: lattice.lons[cell45]!, groundM: 600 }, { polar: 'pg-sport' });
    expect(est45.summary.unflyableReason).toBeNull();
    expect(est45.summary.maxOpenKm).toBeGreaterThan(20);
    expect(est45.routes.every(r => r.windAdvisory === true)).toBe(true);

    // Per-polar ceiling cell (col 8, 56 km/h aloft): pg-club (0) blocked (> 54 km/h), pg-sport (1) flyable (<= 58.5 km/h)
    expect(tile.frameFlags[slotAt(8)]! & XC_FRAME_HAZARD).toBe(0);
    expect(decodeXcKm(tile.openCodes[0]![slotAt(8)]!)).toBe(0);
    expect(decodeXcKm(tile.openCodes[1]![slotAt(8)]!)).toBeGreaterThan(0);

    // 65 km/h aloft cell (col 11, calm 10 m gust): real map-data lattice keeps XC_FRAME_HAZARD=0, blocks PG polars, and flies hang-glider (> 20 km)
    expect(tile.frameFlags[slotAt(11)]! & XC_FRAME_HAZARD).toBe(0);
    expect(decodeXcKm(tile.openCodes[0]![slotAt(11)]!)).toBe(0);
    expect(decodeXcKm(tile.openCodes[1]![slotAt(11)]!)).toBe(0);
    expect(decodeXcKm(tile.openCodes[2]![slotAt(11)]!)).toBe(0);
    expect(decodeXcKm(tile.openCodes[3]![slotAt(11)]!)).toBeGreaterThan(20);
    const cell65 = latRow * lattice.columns + 11;
    const est65Sport = suggestXcRoutes(lattice, { lat: lattice.lats[cell65]!, lon: lattice.lons[cell65]!, groundM: 600 }, { polar: 'pg-sport' });
    expect(est65Sport.routes).toHaveLength(0);
    expect(est65Sport.summary.unflyableReason).toBe('hazard');
    const est65Hg = suggestXcRoutes(lattice, { lat: lattice.lats[cell65]!, lon: lattice.lons[cell65]!, groundM: 600 }, { polar: 'hang-glider' });
    expect(est65Hg.summary.unflyableReason).toBeNull();
    expect(est65Hg.summary.maxOpenKm).toBeGreaterThan(20);
    expect(est65Hg.routes.every(r => r.windAdvisory === true)).toBe(true);

    // 85 km/h aloft gale (col 17, adjacent to HG-flyable col 15): 0 km for ALL polars + XC_FRAME_HAZARD set
    expect(tile.frameFlags[slotAt(17)]! & XC_FRAME_HAZARD).toBe(XC_FRAME_HAZARD);
    for (let p = 0; p < tile.polars.length; p++) {
      expect(decodeXcKm(tile.openCodes[p]![slotAt(17)]!)).toBe(0);
    }
    const cell85 = latRow * lattice.columns + 17;
    const est85 = suggestXcRoutes(lattice, { lat: lattice.lats[cell85]!, lon: lattice.lons[cell85]!, groundM: 600 }, { polar: 'hang-glider' });
    expect(est85.routes).toHaveLength(0);
    expect(est85.summary.unflyableReason).toBe('hazard');
  });

  it('steps down a detail tile that exceeds XC_TILE_BYTES at 128 cells while keeping its neighbour at 128x128 (#1944)', async () => {
    // 182x128 grid at ~36°N spanning zoom-5 detail tile 5/6/12 (lon -112.5..-101.25, cols 0..127)
    // and its eastern neighbour 5/7/12 (lon -101.25..-96.5, cols 128..181).
    // 16 daylight frames with high per-cell reach entropy in 5/6/12 push 5/6/12 past XC_TILE_BYTES
    // at 128x128 so it steps down to 96x96 while calm neighbour 5/7/12 stays at 128x128.
    const baseMs = Date.parse('2026-07-01T18:00:00Z');
    const frameTimes = Array.from({ length: 14 }, (_, d) => new Date(baseMs + d * 86_400_000).toISOString());
    const { store, manifest, mapDataRef } = buildSyntheticStore({
      width: 182, height: 128, lat0: 40.95, lon0: -112.5, dLat: -0.07, dLon: 11.25 / 128,
      reuseFrameShards: true,
      frameTimes,
      cellAt: () => ({ wStar: 2.2, liftMsl: 2600, liftAgl: 2000, windU: 2, windV: 0 })
    });

    const realSolve = vi.mocked(solveXcGrid).getMockImplementation()!;
    let polarIdx = 0;
    vi.mocked(solveXcGrid).mockImplementation(lattice => {
      const p = polarIdx++;
      const { columns, rows, frames } = lattice;
      const cells = columns * rows, slots = frames.length * cells;
      const openM = new Float32Array(slots);
      const triangleM = new Float32Array(slots);
      const bearingDeg = new Int16Array(slots);
      for (let f = 0; f < frames.length; f++) {
        const fOff = f * cells;
        for (let r = 0; r < rows; r++) {
          const rOff = fOff + r * columns;
          for (let c = 0; c < columns; c++) {
            const i = rOff + c;
            if (c >= 128) {
              openM[i] = 60_000 + p * 15_000;
              triangleM[i] = 40_000 + p * 10_000;
              bearingDeg[i] = 90;
            } else {
              let h = (((f + 1) * 73_856_093) ^ ((c + 1) * 19_349_663) ^ ((r + 1) * 83_492_791) ^ ((p + 1) * 2_654_435_761)) >>> 0;
              h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
              h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
              h = (h ^ (h >>> 16)) >>> 0;
              openM[i] = decodeXcKm(h & 0xff) * 1000;
              triangleM[i] = decodeXcKm((h >>> 8) & 0xff) * 1000;
              bearingDeg[i] = ((h >>> 16) % 360);
            }
          }
        }
      }
      return { openM, triangleM, bearingDeg } as ReturnType<typeof solveXcGrid>;
    });

    let built;
    try {
      built = await buildXcFile(store, manifest, mapDataRef);
    } finally {
      vi.mocked(solveXcGrid).mockImplementation(realSolve);
    }
    const index = parseXcFile(built.bytes);
    const noisyEntry = index.tile(XC_DETAIL_ZOOM, 6, 12)!;
    const calmEntry = index.tile(XC_DETAIL_ZOOM, 7, 12)!;
    expect(noisyEntry).toBeDefined();
    expect(calmEntry).toBeDefined();
    expect(noisyEntry.bytes).toBeLessThanOrEqual(XC_TILE_BYTES);
    expect(calmEntry.bytes).toBeLessThanOrEqual(XC_TILE_BYTES);

    const noisyTile = await decodeXcTile(built.bytes.subarray(noisyEntry.offset, noisyEntry.offset + noisyEntry.bytes));
    const calmTile = await decodeXcTile(built.bytes.subarray(calmEntry.offset, calmEntry.offset + calmEntry.bytes));
    const ovEntry = index.tile(XC_OVERVIEW_ZOOM, 0, 0)!;
    const ovTile = await decodeXcTile(built.bytes.subarray(ovEntry.offset, ovEntry.offset + ovEntry.bytes));
    expect(ovEntry.bytes).toBeLessThanOrEqual(XC_TILE_BYTES);
    expect(ovTile.columns).toBeLessThan(180);
    expect(noisyTile.columns).toBe(96);
    expect(noisyTile.rows).toBe(96);
    expect(calmTile.columns).toBe(128);
    expect(calmTile.rows).toBe(128);
    expect(built.steppedTiles).toEqual(expect.arrayContaining([
      { tile: '5/6/12', columns: 96, rows: 96, bytes: noisyEntry.bytes },
      { tile: '0/0/0', columns: ovTile.columns, rows: ovTile.rows, bytes: ovEntry.bytes }
    ]));
    expect(built.steppedTiles?.some(t => t.tile === '5/7/12')).toBe(false);
  }, 30_000);
});
