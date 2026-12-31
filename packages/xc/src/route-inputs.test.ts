import { expect, it, vi } from 'vitest';
import { STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { gridToGeographic, type Grid } from '@av/contracts/geometry';
import { ROUTE_CELL_BYTES, ROUTE_POOLED_BYTES, routeGrid } from '@av/contracts/route-weather';
import {
  CLOUD_CUMULUS, CLOUD_HILLS, CLOUD_LAND, CLOUD_TIER_SHIFT, encodeLift, encodeOverviewMode, FIELD_ENCODINGS, FIELD_TILE_SIZE, fieldLayout, LIFT_OVERVIEW_TILE_SIZE,
  overviewChunkId, overviewMode, OVERVIEW_TERRAIN_ENCODING, OVERVIEW_TERRAIN_FIELD, toBytePlanes, WIND_LIFT_MODE, WIND_OVERVIEW_CELLS, WIND_SPEED_SCALE, windOverviewLayout
} from '@av/contracts/wind-data';
import { captureRouteFrames } from './capture-route.ts';
import { buildMapDataXcLattice, type MapDataChunkProvider, type XcLattice } from './lattice.ts';
import { routeInputs, ROUTE_FIELDS, WIND_500M_AGL_MODE, writeRouteCell, type PooledScalar } from './route-inputs.ts';
import { suggestXcRoutes } from './task-optimizer.ts';

// A GFS strip crossing the date line. Each native cell covers four lift texels.
const nativeGrid = {
  kind: 'regular-latlon' as const, width: 720, height: 13, earthRadiusM: 6_371_229,
  lon0: -180, lat0: 3, dx: 0.5, dy: -0.5, wrapLongitude: true
};
const fineGrid = { ...nativeGrid, width: 2880, height: 52, dx: 0.125, dy: -0.125 };
const frames = [0, 1, 2].map(hour => {
  const validMs = Date.UTC(2026, 2, 20, hour);
  return { id: String(hour), validMs, validTime: new Date(validMs).toISOString() };
});
const common = { model: 'gfs', buildId: 'fixture', localSolarDate: '2026-03-20', nativeGrid, fineGrid, frames };
const window = { lat: 0, lon: 180, radiusM: 250_000 };
const values = {
  'thermal-velocity': 2.41, 'surface-lcl-msl': 1800, 'star-rating': 4, 'precip-rate': 0,
  'wind-gust-10m': 5.37, 'cape-jkg': 250, [OVERVIEW_TERRAIN_FIELD]: 500
};

function source(change?: 'terrain' | 'scale' | 'wind' | 'cape' | 'low' | 'tall'): MapDataChunkProvider {
  return {
    async readFrame(frame) {
      const fields = [OVERVIEW_TERRAIN_FIELD, ...ROUTE_FIELDS].map(layer => {
        const { scale, offset } = layer === OVERVIEW_TERRAIN_FIELD ? OVERVIEW_TERRAIN_ENCODING : FIELD_ENCODINGS[layer]!;
        return { layer, scale, offset, levels: [{ stride: 1 }], shards: [] };
      });
      const overview = [{ stride: 2, shards: [] }];
      if (frame === '1') {
        if (change === 'terrain') fields[0]!.offset++;
        if (change === 'scale') fields[1]!.scale++;
        if (change === 'wind') overview[0]!.stride = 4;
        if (change === 'cape') fields.pop();
      }
      return { version: 6, frame, levels: 1, tileSize: 16, fineTileSize: 64, wind: [], fine: [],
        lift: [{ stride: 2, shards: [] }], overview, fields };
    },
    async readSpans(frame, kind, _, size, spans) {
      const map = new Map<number, Uint8Array>();
      for (const { start, count } of spans) for (let id = start; id < start + count; id++) {
        const raw = new Uint8Array(size), view = new DataView(raw.buffer);
        if (kind === 'lift-2') {
          for (let i = 0; i < LIFT_OVERVIEW_TILE_SIZE ** 2; i++) {
            const x = i % LIFT_OVERVIEW_TILE_SIZE;
            // A covered fringe beside an outside center, a missing off-center and a no-lift center.
            const status = x === 2 ? STATUS_OUTSIDE : x === 5 ? STATUS_UNAVAILABLE : x === 6 ? STATUS_NO_LIFT : STATUS_VALID;
            view.setUint16(i * 6, encodeLift(change === 'tall' && x === 3 ? 40_000 : 2700), true);
            view.setUint16(i * 6 + 2, encodeLift(frame.frame === '0' && x % 2 ? 1100 : change === 'low' && x % 4 === 0 ? 2300 : 2100), true);
            view.setUint8(i * 6 + 4, status);
          }
          map.set(id, toBytePlanes(raw, 6));
        } else if (kind.startsWith('overview-')) {
          const top = Math.floor(id / windOverviewLayout(nativeGrid, frame.overview![0]!.stride).tiles) === WIND_LIFT_MODE;
          map.set(id, encodeOverviewMode(new Float32Array(WIND_OVERVIEW_CELLS).fill(top ? -2.13 : 1.02),
            new Float32Array(WIND_OVERVIEW_CELLS).fill(top ? 0.7 : -1.03), new Uint8Array(WIND_OVERVIEW_CELLS)));
        } else {
          const fd = frame.fields!.find(f => kind === 'field-' + f.layer)!;
          for (let i = 0; i < FIELD_TILE_SIZE ** 2; i++) {
            const x = id % Math.ceil(nativeGrid.width / FIELD_TILE_SIZE) * FIELD_TILE_SIZE + i % FIELD_TILE_SIZE;
            const value = fd.layer === 'wind-gust-10m' && x === 4 ? 20 : values[fd.layer as keyof typeof values];
            const flags = fd.layer === 'surface-lcl-msl' && x < 2 ? CLOUD_HILLS | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT)
              : fd.layer === 'cape-jkg' && x === 5 ? STATUS_UNAVAILABLE : STATUS_VALID;
            view.setUint16(i * 3, Math.round(value * fd.scale) + fd.offset, true);
            view.setUint8(i * 3 + 2, flags);
          }
          map.set(id, toBytePlanes(raw, 3));
        }
      }
      return map;
    }
  };
}

function data(lattice: XcLattice, origin = window) {
  return { ...lattice, projectToLattice: lattice.projectToLattice!(origin.lat, origin.lon) };
}

const unread: MapDataChunkProvider = {
  readFrame() { throw new Error('unexpected descriptor read'); },
  readSpans() { throw new Error('unexpected map read'); }
};

function select(encoded: readonly Uint8Array[], grid: Grid, from = 0) {
  const { width, cellBytes } = routeGrid(grid);
  return async (xs: Int32Array, ys: Int32Array) => {
    if (grid.wrapLongitude) expect(xs[0]!).toBeGreaterThan(xs.at(-1)!);
    let next = 0;
    // A one-frame backing store catches retained references when a later group overwrites the first hour.
    const out = new Uint8Array(xs.length * ys.length * cellBytes);
    return async (frame: number) => {
      expect(frame).toBe(next++);
      const bytes = encoded[from + frame]!;
      let offset = 0;
      for (const y of ys) for (const x of xs) {
        const start = (y * width + x) * cellBytes;
        out.set(bytes.subarray(start, start + cellBytes), offset);
        offset += cellBytes;
      }
      return out;
    };
  };
}

it('replays wrapped native inputs through the same window, selected-hour crest and hazard decisions', async () => {
  const encoded: Uint8Array[] = [];
  const capture = captureRouteFrames(async (index, bytes) => {
    expect(index).toBe(encoded.length);
    encoded.push(bytes!);
  });
  await buildMapDataXcLattice({ ...common, provider: source(), capture });
  expect(encoded).toHaveLength(3);
  for (const from of [0, 1]) {
    const selection = { ...common, frames: frames.slice(from), window };
    const raw = await buildMapDataXcLattice({ ...selection, provider: source() });
    const copy = await buildMapDataXcLattice({ ...selection, provider: unread, readRouteWindow: select(encoded, nativeGrid, from) });
    const center = Math.floor(copy.covered.length / 2);
    expect(copy.crestM[center]).toBe(from === 0 ? 1600 : 600);
    expect(copy.hazard[center]).toBe(from === 0 ? 1 : 0);
    expect(copy.unavailable[center + 2]).toBe(1);
    expect(copy.unavailable[center + 5]).toBe(1);
    expect(copy.windU[center]).toBe(Math.fround((1.02 - 2.13) / 2));
    expect(data(copy)).toEqual(data(raw));
    expect(suggestXcRoutes(copy, window)).toEqual(suggestXcRoutes(raw, window));
  }
  await expect(buildMapDataXcLattice({
    ...common, window, provider: unread, async readRouteWindow() { return async () => encoded[0]!; }
  })).rejects.toThrow('Incomplete route weather window');
});

it('packs the crest and the lowest ground in v4 cells, and reads v3 cells without a lowest ground (#1987)', () => {
  const wind = [1, -1, STATUS_VALID] as const, calm = [0, 0, STATUS_UNAVAILABLE] as const;
  for (const cellBytes of [ROUTE_CELL_BYTES, ROUTE_POOLED_BYTES]) {
    const bytes = new Uint8Array(cellBytes * 4), view = new DataView(bytes.buffer);
    writeRouteCell(view, 0, [2700, 1100, STATUS_VALID, 1650, false, 580.4], wind, wind, cellBytes, false, 'v4');
    // A lowest ground above the cell's own ground is cut to it.
    writeRouteCell(view, 1, [2700, 1100, STATUS_VALID, 1650, false, 1700], wind, wind, cellBytes, false, 'v4');
    writeRouteCell(view, 2, [0, 0, STATUS_UNAVAILABLE, -Infinity, true], calm, calm, cellBytes, false, 'v4');
    writeRouteCell(view, 3, [2700, 1100, STATUS_VALID, 1650, false, 580], wind, wind, cellBytes, false, 'v3');
    const v4 = routeInputs(bytes, cellBytes, 'v4');
    expect(v4.lift(0)).toEqual([2700, 1100, STATUS_VALID, 1650, false, 580]);
    expect(v4.lift(1)![5]).toBe(1600);
    expect(v4.lift(2)).toEqual([0, 0, STATUS_UNAVAILABLE, -Infinity, true, NaN]);
    expect(v4.wind(0, WIND_LIFT_MODE)).toEqual(wind);
    expect(routeInputs(bytes, cellBytes, 'v3').lift(3)).toEqual([2700, 1100, STATUS_VALID, 1650, false, NaN]);
    view.setInt16(7, 1660, true);
    expect(() => v4.lift(0)).toThrow('Bad route lift');
    view.setInt16(2 * cellBytes + 7, 0, true);
    expect(() => v4.lift(2)).toThrow('Bad route lift');
    expect(() => writeRouteCell(view, 0, [2700, 1100, STATUS_VALID, 40_000, false, 580], wind, wind, cellBytes, false, 'v4')).toThrow('Route ground out of range');
  }
});

it('measures the lowest ground on the map and in its v4 copy alike, and keeps the cell ground for a v3 copy (#1987)', async () => {
  const encoded: Uint8Array[] = [];
  await buildMapDataXcLattice({ ...common, provider: source('low'), capture: captureRouteFrames(async (_, bytes) => { encoded.push(bytes!); }) });
  const map = await buildMapDataXcLattice({ ...common, window, provider: source('low') });
  // The same copy as `v3` stored it: a Float32 crest in place of the two Int16 grounds.
  const v3 = encoded.map(bytes => {
    const out = bytes.slice(), view = new DataView(out.buffer), inputs = routeInputs(bytes);
    for (let cell = 0; cell * ROUTE_CELL_BYTES < out.length; cell++) if (inputs.lift(cell)) view.setFloat32(cell * ROUTE_CELL_BYTES + 5, inputs.lift(cell)![3], true);
    return out;
  });
  const selection = { ...common, window, provider: unread };
  const v4Copy = await buildMapDataXcLattice({ ...selection, readRouteWindow: select(encoded, nativeGrid) });
  const v3Copy = await buildMapDataXcLattice({
    ...selection, async readRouteWindow(xs, ys) { return Object.assign((await select(v3, nativeGrid)(xs, ys))!, { version: 'v3' as const }); }
  });
  expect(v4Copy.lowGroundM).toEqual(map.lowGroundM);
  expect(v4Copy.groundM).toEqual(map.groundM);
  expect(v3Copy.groundM).toEqual(map.groundM);
  expect(v3Copy.lowGroundM).toEqual(v3Copy.groundM);
  const lower = map.lowGroundM!.filter((low, cell) => low < map.groundM[cell]!);
  expect(lower.length).toBeGreaterThan(0);
  expect(Math.min(...lower)).toBe(400);
});

it('withdraws the copy and keeps the reach solve where ground does not fit a v4 cell (#1987)', async () => {
  const saved: (Uint8Array | undefined)[] = [], errors: unknown[] = [];
  const capture = captureRouteFrames(async (_, bytes, error) => { saved.push(bytes); errors.push(error); });
  const lattice = await buildMapDataXcLattice({ ...common, provider: source('tall'), capture });
  expect(lattice.covered.some(Boolean)).toBe(true);
  expect(saved).toEqual([undefined]);
  expect(errors).toEqual([undefined]);
});

it('rejects invalid compact wind or lost crest data', () => {
  const bytes = new Uint8Array(ROUTE_CELL_BYTES), view = new DataView(bytes.buffer);
  bytes[0] = 128;
  view.setFloat32(5, NaN, true);
  view.setInt16(35, -1, true);
  bytes[39] = STATUS_UNAVAILABLE;
  const inputs = routeInputs(bytes);
  expect(() => inputs.lift(0)).toThrow('Bad route lift');
  expect(() => inputs.wind(0, WIND_LIFT_MODE)).toThrow('Bad route wind');
});

it.each(['terrain', 'scale', 'wind', 'cape'] as const)('withdraws the whole copy if %s changes after a valid frame', async change => {
  const framesWritten: boolean[] = [];
  const capture = captureRouteFrames(async (_, bytes) => { framesWritten.push(!!bytes); });
  await buildMapDataXcLattice({ ...common, provider: source(change), capture });
  expect(framesWritten).toEqual([true, false]);
});

const projected: Grid[] = [
  { kind: 'lambert-conformal', width: 103, height: 55, earthRadiusM: 6370000, centralMeridianDeg: -78.5,
    latitudeOfOriginDeg: 38.7, standardParallel1Deg: 37.5, standardParallel2Deg: 39.5,
    x0M: -77500, y0M: -56500, dxM: 1000, dyM: 1000, wrapLongitude: false },
  { kind: 'rotated-latlon', width: 35, height: 19, earthRadiusM: 6371229, lon0: -14.82, lat0: -12.3,
    dx: 0.0225, dy: 0.0225, southPoleLatDeg: -36.08852, southPoleLonDeg: -114.694858, wrapLongitude: false },
  { ...nativeGrid, width: 86, height: 46, lon0: 6, lat0: 45, dx: 0.01, dy: -0.01, wrapLongitude: false }
];

function regional(grid: Grid, failInterior = false): MapDataChunkProvider {
  const base = source(), { stride } = routeGrid(grid);
  return {
    async readFrame(id) {
      const frame = await base.readFrame(id);
      return { ...frame, fields: frame.fields!.map(fd => ({ ...fd, levels: [{ stride: 1 }, { stride: 2 }, { stride: 4 }] })) };
    },
    async readSpans(frame, kind, shards, size, spans, signal) {
      if (kind.startsWith('overview-')) return base.readSpans(frame, kind, shards, size, spans, signal);
      const map = new Map<number, Uint8Array>();
      for (const { start, count } of spans) for (let id = start; id < start + count; id++) {
        const bytes = new Uint8Array(size), view = new DataView(bytes.buffer);
        if (kind === 'lift-2') {
          for (let i = 0; i < LIFT_OVERVIEW_TILE_SIZE ** 2; i++) {
            const x = id % Math.ceil(grid.width / LIFT_OVERVIEW_TILE_SIZE) * LIFT_OVERVIEW_TILE_SIZE + i % LIFT_OVERVIEW_TILE_SIZE;
            // Frame zero is empty in the western window. In frame one, a corner alone lies outside coverage.
            const outside = frame.frame === '0' && x < 10 * stride || frame.frame === '1' && x === 4 * stride;
            view.setUint16(i * 6, encodeLift(2700), true);
            view.setUint16(i * 6 + 2, encodeLift(x % 3 === 0 ? 1900 : 2100), true);
            view.setUint8(i * 6 + 4, outside ? STATUS_OUTSIDE : STATUS_VALID);
          }
          map.set(id, toBytePlanes(bytes, 6));
        } else {
          const fd = frame.fields!.find(f => kind === 'field-' + f.layer)!;
          const coarse = id >= fieldLayout(grid, 1).total;
          if (failInterior && coarse && fd.layer === 'wind-gust-10m') throw new Error('missing interior gusts');
          for (let i = 0; i < FIELD_TILE_SIZE ** 2; i++) {
            const x = i % FIELD_TILE_SIZE;
            let value = values[fd.layer as keyof typeof values], status = STATUS_VALID;
            if (fd.layer === 'wind-gust-10m' && !coarse) value = 20.25;
            if (fd.layer === 'thermal-velocity' || fd.layer === 'surface-lcl-msl') {
              if (x % 5 === 0) status = STATUS_OUTSIDE;
              value += x * (fd.layer === 'thermal-velocity' ? 0.01 : 1);
            }
            if (fd.layer === 'cape-jkg' && x === 1) status = STATUS_UNAVAILABLE;
            if (fd.layer === OVERVIEW_TERRAIN_FIELD) value += x;
            view.setUint16(i * 3, Math.round(value * fd.scale) + fd.offset, true);
            view.setUint8(i * 3 + 2, status);
          }
          map.set(id, toBytePlanes(bytes, 3));
        }
      }
      return map;
    }
  };
}

it.each(projected)('preserves selected-frame edge hazards and partial footprints on $kind', async grid => {
  const { stride, width, height, cellBytes } = routeGrid(grid);
  const localFrames = frames.map((fr, i) => {
    const validMs = Date.UTC(2026, 2, 20, grid.kind === 'regular-latlon' ? 11 + i : 16 + i);
    return { ...fr, validMs, validTime: new Date(validMs).toISOString() };
  });
  const params = { ...common, nativeGrid: grid, fineGrid: { ...grid, width: 2 * grid.width, height: 2 * grid.height }, frames: localFrames };
  const encoded: Uint8Array[] = [];
  const capture = captureRouteFrames(async (_, bytes) => {
    expect(bytes?.length).toBe(width * height * cellBytes);
    encoded.push(bytes!);
  });
  const rawReach = await buildMapDataXcLattice({ ...params, provider: regional(grid) });
  const captured = await buildMapDataXcLattice({ ...params, provider: regional(grid), capture });
  expect(data(captured)).toEqual(data(rawReach));
  for (const c of [5, 13]) for (const from of [0, 1]) {
    const origin = { ...gridToGeographic(grid, c * stride + (stride - 1) / 2, 4 * stride)!, radiusM: 5000 };
    const selection = { ...params, window: origin, frames: localFrames.slice(from) };
    const raw = await buildMapDataXcLattice({ ...selection, provider: regional(grid) });
    const copy = await buildMapDataXcLattice({ ...selection, provider: unread, readRouteWindow: select(encoded, grid, from) });
    expect(data(copy, origin)).toEqual(data(raw, origin));
    expect(suggestXcRoutes(copy, origin)).toEqual(suggestXcRoutes(raw, origin));
    const cells = copy.covered.length, center = Math.floor(cells / 2);
    if (!from && c === 5) expect(copy.hazard.slice(0, cells).some(Boolean)).toBe(false);
    expect(copy.hazard[(1 - from) * cells + center]).toBe(c === 5 ? 1 : 0);
    expect(copy.hazard[(2 - from) * cells + center]).toBe(0);
  }
});

it('preserves native surface-lcl-msl cumulus tier parity between whole-domain reach and interior route-estimate windows', async () => {
  const grid = projected[0]!; // stride 4 pooled regional grid
  const { stride } = routeGrid(grid);
  const localFrames = frames.slice(0, 1).map(fr => ({ ...fr, validMs: Date.UTC(2026, 2, 20, 16), validTime: '2026-03-20T16:00:00.000Z' }));
  const base = source();
  // Native stride-1 carries CLOUD_HILLS + CLOUD_CUMULUS at 850 m on 1 cell; coarse stride-4 drops tier to 0 (majority vote).
  const provider: MapDataChunkProvider = {
    async readFrame(id) {
      const frame = await base.readFrame(id);
      return { ...frame, fields: frame.fields!.map(fd => ({ ...fd, levels: [{ stride: 1 }, { stride: 2 }, { stride: 4 }] })) };
    },
    async readSpans(frame, kind, shards, size, spans, signal) {
      if (kind.startsWith('overview-')) return base.readSpans(frame, kind, shards, size, spans, signal);
      const map = new Map<number, Uint8Array>();
      for (const { start, count } of spans) for (let id = start; id < start + count; id++) {
        const bytes = new Uint8Array(size), view = new DataView(bytes.buffer);
        if (kind === 'lift-2') {
          for (let i = 0; i < LIFT_OVERVIEW_TILE_SIZE ** 2; i++) {
            view.setUint16(i * 6, encodeLift(2700), true);
            view.setUint16(i * 6 + 2, encodeLift(2000), true);
            view.setUint8(i * 6 + 4, STATUS_VALID);
          }
          map.set(id, toBytePlanes(bytes, 6));
        } else {
          const fd = frame.fields!.find(f => kind === 'field-' + f.layer)!;
          const coarse = id >= fieldLayout(grid, 1).total;
          for (let i = 0; i < FIELD_TILE_SIZE ** 2; i++) {
            let value = values[fd.layer as keyof typeof values], flags = STATUS_VALID;
            if (fd.layer === 'surface-lcl-msl') {
              value = 850;
              flags = coarse ? (STATUS_VALID | CLOUD_HILLS) : (STATUS_VALID | CLOUD_HILLS | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT));
            }
            view.setUint16(i * 3, Math.round(value * fd.scale) + fd.offset, true);
            view.setUint8(i * 3 + 2, flags);
          }
          map.set(id, toBytePlanes(bytes, 3));
        }
      }
      return map;
    }
  };
  const params = { ...common, nativeGrid: grid, fineGrid: { ...grid, width: 2 * grid.width, height: 2 * grid.height }, frames: localFrames };
  const encoded: Uint8Array[] = [];
  const capture = captureRouteFrames(async (_, bytes) => { encoded.push(bytes!); });
  const whole = await buildMapDataXcLattice({ ...params, provider, capture });
  const origin = { ...gridToGeographic(grid, 12 * stride + 1.5, 6 * stride + 1.5)!, radiusM: 5000 };
  const rawInterior = await buildMapDataXcLattice({ ...params, window: origin, provider });
  const compactInterior = await buildMapDataXcLattice({ ...params, window: origin, provider: unread, readRouteWindow: select(encoded, grid, 0) });
  const center = Math.floor(rawInterior.covered.length / 2);
  expect(whole.hazard[6 * whole.columns + 12]).toBe(1);
  expect(rawInterior.hazard[center]).toBe(1);
  expect(compactInterior.hazard[center]).toBe(1);
  expect(data(compactInterior, origin)).toEqual(data(rawInterior, origin));
});

it('detects diagonal domain boundaries on top-right and bottom-left footprint corners in both live windows and archived route weather', async () => {
  const grid = projected[0]!; // Lambert conformal, stride 4 -> 4x4 lift-2 texels per lattice cell
  const { stride } = routeGrid(grid);
  const localFrames = frames.slice(0, 1).map(fr => ({ ...fr, validMs: Date.UTC(2026, 2, 20, 16), validTime: '2026-03-20T16:00:00.000Z' }));
  const base = source();
  const fineGrid = { ...grid, width: 2 * grid.width, height: 2 * grid.height };
  // Target cell (c=12, r=6) has native footprint x=[48..51], y=[24..27] and lift-2 texels lx=[48..51], ly=[24..27].
  // Place STATUS_OUTSIDE only at top-right (51, 24) or bottom-left (48, 27) — leaving (48, 24) and (51, 27) valid.
  for (const corner of ['top-right', 'bottom-left', 'none'] as const) {
    const outX = corner === 'top-right' ? 12 * stride + stride - 1 : corner === 'bottom-left' ? 12 * stride : -1;
    const outY = corner === 'top-right' ? 6 * stride : corner === 'bottom-left' ? 6 * stride + stride - 1 : -1;
    const provider: MapDataChunkProvider = {
      async readFrame(id) {
        const frame = await base.readFrame(id);
        return { ...frame, fields: frame.fields!.map(fd => ({ ...fd, levels: [{ stride: 1 }, { stride: 2 }, { stride: 4 }] })) };
      },
      async readSpans(frame, kind, shards, size, spans, signal) {
        if (kind.startsWith('overview-')) return base.readSpans(frame, kind, shards, size, spans, signal);
        const map = new Map<number, Uint8Array>();
        for (const { start, count } of spans) for (let id = start; id < start + count; id++) {
          const bytes = new Uint8Array(size), view = new DataView(bytes.buffer);
          if (kind === 'lift-2') {
            const tileCols = Math.ceil(grid.width / LIFT_OVERVIEW_TILE_SIZE);
            const tileX = (id % tileCols) * LIFT_OVERVIEW_TILE_SIZE;
            const tileY = Math.floor(id / tileCols) * LIFT_OVERVIEW_TILE_SIZE;
            for (let i = 0; i < LIFT_OVERVIEW_TILE_SIZE ** 2; i++) {
              const x = tileX + (i % LIFT_OVERVIEW_TILE_SIZE);
              const y = tileY + Math.floor(i / LIFT_OVERVIEW_TILE_SIZE);
              const outside = x === outX && y === outY;
              view.setUint16(i * 6, encodeLift(2700), true);
              view.setUint16(i * 6 + 2, encodeLift(2000), true);
              view.setUint8(i * 6 + 4, outside ? STATUS_OUTSIDE : STATUS_VALID);
            }
            map.set(id, toBytePlanes(bytes, 6));
          } else {
            const fd = frame.fields!.find(f => kind === 'field-' + f.layer)!;
            const coarse = id >= fieldLayout(grid, 1).total;
            for (let i = 0; i < FIELD_TILE_SIZE ** 2; i++) {
              // Severe gust exists only at native stride 1; coarse stride 4 is benign so hazard proves edge detection.
              const value = fd.layer === 'wind-gust-10m' && !coarse ? 20.25 : values[fd.layer as keyof typeof values];
              view.setUint16(i * 3, Math.round(value * fd.scale) + fd.offset, true);
              view.setUint8(i * 3 + 2, STATUS_VALID);
            }
            map.set(id, toBytePlanes(bytes, 3));
          }
        }
        return map;
      }
    };

    const params = { ...common, nativeGrid: grid, fineGrid, frames: localFrames };
    const encoded: Uint8Array[] = [];
    const capture = captureRouteFrames(async (_, bytes) => { encoded.push(bytes!); });
    await buildMapDataXcLattice({ ...params, provider, capture });
    const origin = { ...gridToGeographic(grid, 12 * stride + 1.5, 6 * stride + 1.5)!, radiusM: 5000 };
    const raw = await buildMapDataXcLattice({ ...params, window: origin, provider });
    const copy = await buildMapDataXcLattice({ ...params, window: origin, provider: unread, readRouteWindow: select(encoded, grid, 0) });
    const center = Math.floor(raw.covered.length / 2);
    const expectedHazard = corner === 'none' ? 0 : 1;
    expect(raw.hazard[center]).toBe(expectedHazard);
    expect(copy.hazard[center]).toBe(expectedHazard);
    expect(data(copy, origin)).toEqual(data(raw, origin));
  }
});

it('withdraws the optional copy on a failed interior read and completes the native reach solve', async () => {
  const grid = projected[0]!, params = { ...common, nativeGrid: grid, fineGrid: grid };
  const failures: unknown[] = [];
  const reach = await buildMapDataXcLattice({ ...params, provider: regional(grid, true),
    capture: captureRouteFrames(async (_, bytes, error) => { expect(bytes).toBeUndefined(); failures.push(error); })
  });
  expect(failures).toEqual([new Error('missing interior gusts')]);
  expect(data(reach)).toEqual(data(await buildMapDataXcLattice({ ...params, provider: regional(grid) })));
});

it('reads distinct 500 m AGL and lift-top compact wind slots across statuses and rejects unsupported modes before slot reads', () => {
  expect(WIND_500M_AGL_MODE).toBe(overviewMode(500));
  expect(WIND_500M_AGL_MODE).not.toBe(WIND_LIFT_MODE);
  const unsupportedModes = [
    overviewMode('surface'),
    overviewMode(750),
    overviewMode(500, 'msl'),
    overviewMode(250),
    -1,
    99,
    Number.NaN
  ];
  const cases: ReadonlyArray<{ mid: [number, number, number]; top: [number, number, number] }> = [
    { mid: [3.45, -1.25, STATUS_VALID], top: [-4.12, 2.88, STATUS_VALID] },
    { mid: [2.1, 0.75, STATUS_VALID], top: [0, 0, STATUS_NO_LIFT] },
    { mid: [0, 0, STATUS_NO_LIFT], top: [6.5, -3.25, STATUS_VALID] },
    { mid: [0, 0, STATUS_UNAVAILABLE], top: [-1.5, 4.2, STATUS_VALID] },
    { mid: [5.05, -0.4, STATUS_VALID], top: [0, 0, STATUS_UNAVAILABLE] },
    { mid: [0, 0, STATUS_OUTSIDE], top: [0, 0, STATUS_OUTSIDE] }
  ];

  for (const cellBytes of [ROUTE_CELL_BYTES, ROUTE_POOLED_BYTES]) {
    const bytes = new Uint8Array(cases.length * cellBytes), view = new DataView(bytes.buffer);
    for (const [i, { mid, top }] of cases.entries()) {
      writeRouteCell(view, i, [2700, 2100, STATUS_VALID, 600, false], mid, top, cellBytes, false);
      const midAt = (i + 1) * cellBytes - 10, topAt = (i + 1) * cellBytes - 5;
      expect([view.getInt16(midAt, true), view.getInt16(midAt + 2, true), view.getUint8(midAt + 4)]).toEqual([
        Math.round(mid[0] * WIND_SPEED_SCALE), Math.round(mid[1] * WIND_SPEED_SCALE), mid[2]
      ]);
      expect([view.getInt16(topAt, true), view.getInt16(topAt + 2, true), view.getUint8(topAt + 4)]).toEqual([
        Math.round(top[0] * WIND_SPEED_SCALE), Math.round(top[1] * WIND_SPEED_SCALE), top[2]
      ]);
    }

    const inputs = routeInputs(bytes, cellBytes);
    for (const [i, { mid, top }] of cases.entries()) {
      expect(inputs.wind(i, WIND_500M_AGL_MODE)).toEqual(mid);
      expect(inputs.wind(i, overviewMode(500))).toEqual(mid);
      expect(inputs.wind(i, WIND_LIFT_MODE)).toEqual(top);
      expect(inputs.wind(i, overviewMode('lift'))).toEqual(top);
    }

    // Unsupported modes must fail explicitly and never read the 500 m AGL slot.
    for (const mode of unsupportedModes) {
      expect(() => inputs.wind(0, mode)).toThrow(RangeError);
      expect(() => inputs.wind(0, mode)).toThrow('Unsupported route wind mode');
      expect(() => inputs.wind(999, mode)).toThrow('Unsupported route wind mode');
    }

    // Corrupting the 500 m AGL slot triggers Bad route wind for 500 m AGL only; unsupported modes still reject before reading the slot.
    view.setInt16(cellBytes - 10, -32768, true);
    expect(() => inputs.wind(0, WIND_500M_AGL_MODE)).toThrow('Bad route wind');
    expect(inputs.wind(0, WIND_LIFT_MODE)).toEqual(cases[0]!.top);
    for (const mode of unsupportedModes) {
      expect(() => inputs.wind(0, mode)).toThrow('Unsupported route wind mode');
    }
  }
});

it('binds direct and compact XC wind reads to 500 m AGL and lift-top with distinct vectors, statuses, and zero extra overview chunks', async () => {
  const grid: Grid = {
    kind: 'regular-latlon', width: 12, height: 12, earthRadiusM: 6_371_229,
    lon0: 6.0, lat0: 45.72, dx: 0.06, dy: -0.06, wrapLongitude: false
  };
  const fine: Grid = { ...grid, width: 24, height: 24, dx: 0.03, dy: -0.03 };
  const localFrames = [0, 1].map(hour => {
    const validMs = Date.UTC(2026, 6, 15, 11 + hour);
    return { id: `h${hour}`, validMs, validTime: new Date(validMs).toISOString() };
  });
  const mode500 = overviewMode(500);
  const lay = windOverviewLayout(grid, 2);
  expect(lay.tiles).toBe(1);

  // Per overview column wx (0..5) -> distinct 500 m AGL vs lift-top vectors and statuses.
  const wind500ByWx: ReadonlyArray<[number, number, number]> = [
    [4.2, -1.4, STATUS_VALID],
    [4.2, -1.4, STATUS_VALID],
    [3.0, -2.5, STATUS_VALID],
    [0, 0, STATUS_NO_LIFT],
    [0, 0, STATUS_UNAVAILABLE],
    [3.0, -2.5, STATUS_VALID]
  ];
  const windTopByWx: ReadonlyArray<[number, number, number]> = [
    [-2.0, 3.6, STATUS_VALID],
    [-2.0, 3.6, STATUS_VALID],
    [0, 0, STATUS_NO_LIFT],
    [-5.5, 1.5, STATUS_VALID],
    [-5.5, 1.5, STATUS_VALID],
    [0, 0, STATUS_UNAVAILABLE]
  ];

  const requestedOverviewSpans: Array<readonly { readonly start: number; readonly count: number }[]> = [];
  const provider: MapDataChunkProvider = {
    async readFrame(frame) {
      const fields = [OVERVIEW_TERRAIN_FIELD, ...ROUTE_FIELDS].map(layer => {
        const { scale, offset } = layer === OVERVIEW_TERRAIN_FIELD ? OVERVIEW_TERRAIN_ENCODING : FIELD_ENCODINGS[layer]!;
        return { layer, scale, offset, levels: [{ stride: 1 }], shards: [] };
      });
      return {
        version: 6, frame, levels: 1, tileSize: 16, fineTileSize: 64, wind: [], fine: [],
        lift: [{ stride: 2, shards: [] }], overview: [{ stride: 2, shards: [] }], fields
      };
    },
    async readSpans(frame, kind, _, size, spans) {
      if (kind === 'overview-2') requestedOverviewSpans.push(spans);
      const map = new Map<number, Uint8Array>();
      for (const { start, count } of spans) for (let id = start; id < start + count; id++) {
        if (kind === 'lift-2') {
          const raw = new Uint8Array(size), view = new DataView(raw.buffer);
          for (let i = 0; i < LIFT_OVERVIEW_TILE_SIZE ** 2; i++) {
            const x = i % LIFT_OVERVIEW_TILE_SIZE, y = Math.floor(i / LIFT_OVERVIEW_TILE_SIZE);
            const wx = Math.min(5, Math.floor(x / 2)), wy = Math.min(5, Math.floor(y / 2));
            // wx=1 and (wx=5, wy>=3) have shallow lift (< 650 m AGL) so lift-top wind is not queried.
            const agl = wx === 1 || (wx === 5 && wy >= 3) ? 500 : 2100;
            view.setUint16(i * 6, encodeLift(500 + agl), true);
            view.setUint16(i * 6 + 2, encodeLift(agl), true);
            view.setUint8(i * 6 + 4, STATUS_VALID);
          }
          map.set(id, toBytePlanes(raw, 6));
        } else if (kind === 'overview-2') {
          const mode = Math.floor(id / lay.tiles);
          if (mode === mode500 || mode === WIND_LIFT_MODE) {
            const table = mode === mode500 ? wind500ByWx : windTopByWx;
            const u = new Float32Array(WIND_OVERVIEW_CELLS);
            const v = new Float32Array(WIND_OVERVIEW_CELLS);
            const st = new Uint8Array(WIND_OVERVIEW_CELLS);
            for (let i = 0; i < WIND_OVERVIEW_CELLS; i++) {
              const wx = Math.min(5, i % 32);
              const [cu, cv, cs] = table[wx]!;
              u[i] = cu; v[i] = cv; st[i] = cs;
            }
            map.set(id, encodeOverviewMode(u, v, st));
          } else {
            // Seed decoy/poison wind on intermediate modes (e.g. 750 m AGL inside a whole-domain coalesced span).
            map.set(id, encodeOverviewMode(
              new Float32Array(WIND_OVERVIEW_CELLS).fill(99),
              new Float32Array(WIND_OVERVIEW_CELLS).fill(-99),
              new Uint8Array(WIND_OVERVIEW_CELLS).fill(STATUS_VALID)
            ));
          }
        } else {
          const fd = frame.fields!.find(f => kind === 'field-' + f.layer)!;
          const raw = new Uint8Array(size), view = new DataView(raw.buffer);
          const val = values[fd.layer as keyof typeof values];
          for (let i = 0; i < FIELD_TILE_SIZE ** 2; i++) {
            view.setUint16(i * 3, Math.round(val * fd.scale) + fd.offset, true);
            view.setUint8(i * 3 + 2, STATUS_VALID);
          }
          map.set(id, toBytePlanes(raw, 3));
        }
      }
      return map;
    }
  };

  const params = { ...common, nativeGrid: grid, fineGrid: fine, frames: localFrames };
  const encoded: Uint8Array[] = [];
  const capture = captureRouteFrames(async (_, bytes) => { encoded.push(bytes!); });
  const whole = await buildMapDataXcLattice({ ...params, provider, capture });
  expect(encoded).toHaveLength(2);
  // Whole-domain coalesces only the exact [500 m AGL .. lift-top] span per frame (never surface or 500 m MSL).
  const id500 = overviewChunkId(mode500, 0, lay.tiles), idLift = overviewChunkId(WIND_LIFT_MODE, 0, lay.tiles);
  expect(requestedOverviewSpans).toEqual(localFrames.map(() => [{ start: id500, count: idLift - id500 + 1 }]));

  // Compact archive stores unchanged exact wind bytes for both slots and rejects unsupported modes.
  const decoded = routeInputs(encoded[0]!, ROUTE_CELL_BYTES);
  const frameView = new DataView(encoded[0]!.buffer, encoded[0]!.byteOffset, encoded[0]!.byteLength);
  for (let wx = 0; wx < 6; wx++) {
    const cell = 2 * grid.width + wx * 2;
    const midAt = (cell + 1) * ROUTE_CELL_BYTES - 10, topAt = (cell + 1) * ROUTE_CELL_BYTES - 5;
    expect([frameView.getInt16(midAt, true), frameView.getInt16(midAt + 2, true), frameView.getUint8(midAt + 4)]).toEqual([
      Math.round(wind500ByWx[wx]![0] * WIND_SPEED_SCALE), Math.round(wind500ByWx[wx]![1] * WIND_SPEED_SCALE), wind500ByWx[wx]![2]
    ]);
    expect([frameView.getInt16(topAt, true), frameView.getInt16(topAt + 2, true), frameView.getUint8(topAt + 4)]).toEqual([
      Math.round(windTopByWx[wx]![0] * WIND_SPEED_SCALE), Math.round(windTopByWx[wx]![1] * WIND_SPEED_SCALE), windTopByWx[wx]![2]
    ]);
    expect(decoded.wind(cell, mode500)).toEqual(wind500ByWx[wx]);
    expect(decoded.wind(cell, WIND_LIFT_MODE)).toEqual(windTopByWx[wx]);
  }
  for (const bad of [overviewMode('surface'), overviewMode(750), overviewMode(500, 'msl'), -1, 99]) {
    expect(() => decoded.wind(0, bad)).toThrow('Unsupported route wind mode');
  }

  // Direct vs compact windowed replay requests ONLY the 2 exact mode chunks per frame (zero extra chunks).
  const origin = { ...gridToGeographic(grid, 5.5, 5.5)!, radiusM: 50_000 };
  requestedOverviewSpans.length = 0;
  const raw = await buildMapDataXcLattice({ ...params, window: origin, provider });
  expect(requestedOverviewSpans).toEqual(localFrames.map(() => [{ start: id500, count: 1 }, { start: idLift, count: 1 }]));
  const copy = await buildMapDataXcLattice({ ...params, window: origin, provider: unread, readRouteWindow: select(encoded, grid, 0) });

  const checkCell = (lat: XcLattice, col: number, row: number, u: number, v: number, unav: number) => {
    const idx = row * lat.columns + col;
    expect(lat.windU[idx]).toBe(Math.fround(u));
    expect(lat.windV[idx]).toBe(Math.fround(v));
    expect(lat.unavailable[idx]).toBe(unav);
  };
  for (const lat of [whole, raw, copy]) {
    // r = 2 (wy = 1, deep lift except wx = 1)
    checkCell(lat, 0, 2, (4.2 - 2.0) / 2, (-1.4 + 3.6) / 2, 0); // both valid, agl >= 650
    checkCell(lat, 2, 2, 4.2, -1.4, 0); // agl < 650 -> 500 m AGL only
    checkCell(lat, 4, 2, 3.0, -2.5, 0); // 500 m valid, lift-top NO_LIFT
    checkCell(lat, 6, 2, -5.5, 1.5, 0); // 500 m NO_LIFT, lift-top valid
    checkCell(lat, 8, 2, 0, 0, 1); // 500 m UNAVAILABLE, lift-top valid
    checkCell(lat, 10, 2, 0, 0, 1); // 500 m valid, lift-top UNAVAILABLE (agl >= 650)
    // r = 6 (wy = 3, wx = 5 has agl = 500 < 650 -> lift-top UNAVAILABLE not queried, uses 500 m AGL)
    checkCell(lat, 10, 6, 3.0, -2.5, 0);
  }
  expect(data(copy, origin)).toEqual(data(raw, origin));
  expect(suggestXcRoutes(copy, origin)).toEqual(suggestXcRoutes(raw, origin));
});

it('resolves 500 m AGL overview mode once at module load and rejects an unmapped contract result', async () => {
  try {
    vi.resetModules();
    const unmapped = vi.fn(() => -1);
    vi.doMock('@av/contracts/wind-data', async importOriginal => {
      const actual = await importOriginal<typeof import('@av/contracts/wind-data')>();
      return { ...actual, overviewMode: unmapped };
    });
    await expect(import('./route-inputs.ts')).rejects.toThrow('Unsupported 500 m AGL overview wind mode');
    expect(unmapped).toHaveBeenCalledTimes(1);
    expect(unmapped).toHaveBeenCalledWith(500);

    vi.resetModules();
    let spy!: ReturnType<typeof vi.fn>;
    vi.doMock('@av/contracts/wind-data', async importOriginal => {
      const actual = await importOriginal<typeof import('@av/contracts/wind-data')>();
      spy = vi.fn(actual.overviewMode);
      return { ...actual, overviewMode: spy };
    });
    const mod = await import('./route-inputs.ts');
    const latMod = await import('./lattice.ts');
    expect(mod.WIND_500M_AGL_MODE).toBe(4);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(500);

    const bytes = new Uint8Array(ROUTE_CELL_BYTES * 4), view = new DataView(bytes.buffer);
    for (let i = 0; i < 4; i++) {
      mod.writeRouteCell(view, i, [2700, 2100, STATUS_VALID, 600, false], [1.5, -0.5, STATUS_VALID], [-2.5, 0.75, STATUS_VALID], ROUTE_CELL_BYTES, false);
    }
    const reader = mod.routeInputs(bytes, ROUTE_CELL_BYTES);
    for (let i = 0; i < 4; i++) {
      expect(reader.wind(i, mod.WIND_500M_AGL_MODE)).toEqual([1.5, -0.5, STATUS_VALID]);
      expect(reader.wind(i, WIND_LIFT_MODE)).toEqual([-2.5, 0.75, STATUS_VALID]);
    }
    await latMod.buildMapDataXcLattice({ ...common, frames: frames.slice(0, 1), window, provider: source() });
    // Zero per-cell overviewMode lookups after module load in either consumer path.
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    vi.doUnmock('@av/contracts/wind-data');
    vi.resetModules();
  }
});

it('round-trips pooled route-weather/v3 minClr extremes, missing-terrain fallback, majority no-lift, and sub-sea-level basins', async () => {
  // 1. Direct codec validation: corrupt Infinity clearance fails explicitly, negative -2500 m and null (NaN) round-trip cleanly.
  const cell = new Uint8Array(ROUTE_POOLED_BYTES), dv = new DataView(cell.buffer);
  writeRouteCell(dv, 0, [2400, 600, STATUS_VALID, 1814, false], [1, 0, STATUS_VALID], [1, 0, STATUS_VALID], ROUTE_POOLED_BYTES, false);
  dv.setFloat64(34, 2257, true);
  dv.setUint16(42, Math.round(2052 * FIELD_ENCODINGS['surface-lcl-msl']!.scale) + FIELD_ENCODINGS['surface-lcl-msl']!.offset, true);
  dv.setUint8(44, STATUS_VALID);
  const lclSample = (buf: Uint8Array, idx = 0) => (routeInputs(buf, ROUTE_POOLED_BYTES).fields.get('surface-lcl-msl') as PooledScalar).sample(idx);
  dv.setFloat32(52, -2500, true);
  expect(lclSample(cell).minClr).toBe(-2500);
  dv.setFloat32(52, NaN, true);
  expect(lclSample(cell).minClr).toBeNull();
  dv.setFloat32(52, Infinity, true);
  expect(() => lclSample(cell)).toThrow('Bad route clearance');

  // 2. End-to-end pooled parity across wholeDomain, route-weather/v3, and windowed map-data (both interior and atEdge).
  const grid = projected[0]!; // Lambert conformal stride 6 (6x6 native pixels, 6x6 lift-2 texels per XC cell)
  const { stride } = routeGrid(grid);
  const centerSub = Math.floor((stride - 1) / 2);
  const fineGrid = { ...grid, width: 2 * grid.width, height: 2 * grid.height };
  const localFrames = frames.slice(0, 1).map(fr => ({ ...fr, validMs: Date.UTC(2026, 2, 20, 16), validTime: '2026-03-20T16:00:00.000Z' }));
  const base = source();
  const provider: MapDataChunkProvider = {
    async readFrame(id) {
      const frame = await base.readFrame(id);
      return { ...frame, fields: frame.fields!.map(fd => ({ ...fd, levels: [{ stride: 1 }, { stride: 2 }, { stride: 4 }] })) };
    },
    async readSpans(frame, kind, shards, size, spans, signal) {
      if (kind.startsWith('overview-')) return base.readSpans(frame, kind, shards, size, spans, signal);
      const map = new Map<number, Uint8Array>();
      for (const { start, count } of spans) for (let id = start; id < start + count; id++) {
        const bytes = new Uint8Array(size), view = new DataView(bytes.buffer);
        if (kind === 'lift-2') {
          const tileCols = Math.ceil(grid.width / LIFT_OVERVIEW_TILE_SIZE);
          const tx = (id % tileCols) * LIFT_OVERVIEW_TILE_SIZE, ty = Math.floor(id / tileCols) * LIFT_OVERVIEW_TILE_SIZE;
          for (let i = 0; i < LIFT_OVERVIEW_TILE_SIZE ** 2; i++) {
            const x = tx + (i % LIFT_OVERVIEW_TILE_SIZE), y = ty + Math.floor(i / LIFT_OVERVIEW_TILE_SIZE);
            const c = Math.floor(x / stride), r = Math.floor(y / stride);
            const sx = x % stride, sy = y % stride, sub = sy * stride + sx;
            const isCenter = sx === centerSub && sy === centerSub;
            let msl = 2700, agl = 1200, st = STATUS_VALID;
            if (r === 6 && c === 10) {
              if (isCenter) { msl = 1900; agl = 1200; st = STATUS_VALID; }
              else { msl = 1100; agl = 0; st = STATUS_NO_LIFT; }
            } else if (r === 6 && c === 11) {
              if (isCenter) { msl = 0; agl = 0; st = STATUS_UNAVAILABLE; }
              else { msl = -400; agl = 0; st = STATUS_NO_LIFT; }
            } else if (r === 6 && c === 12) {
              msl = sub === 0 ? 3500 : 2400; agl = sub === 0 ? 500 : 1200;
            } else if (r === 6 && c === 13) {
              msl = 1700; agl = 1200;
            } else if (r === 6 && c === 14 && sx === 0 && sy === 0) {
              st = STATUS_OUTSIDE;
            }
            view.setUint16(i * 6, encodeLift(msl), true);
            view.setUint16(i * 6 + 2, encodeLift(agl), true);
            view.setUint8(i * 6 + 4, st);
          }
          map.set(id, toBytePlanes(bytes, 6));
        } else {
          const fd = frame.fields!.find(f => kind === 'field-' + f.layer)!;
          const coarse = id >= fieldLayout(grid, 1).total;
          const tileCols = Math.ceil(grid.width / FIELD_TILE_SIZE);
          const tx = (id % tileCols) * FIELD_TILE_SIZE, ty = Math.floor(id / tileCols) * FIELD_TILE_SIZE;
          for (let i = 0; i < FIELD_TILE_SIZE ** 2; i++) {
            const x = tx + (i % FIELD_TILE_SIZE), y = ty + Math.floor(i / FIELD_TILE_SIZE);
            const c = Math.floor(x / stride), r = Math.floor(y / stride), sub = (y % stride) * stride + (x % stride);
            let value = values[fd.layer as keyof typeof values], flags = STATUS_VALID;
            if (!coarse && fd.layer === OVERVIEW_TERRAIN_FIELD) {
              if (r === 6 && c === 12) value = 3000;
              else if (r === 6 && c === 13 && sub === 0) flags = STATUS_UNAVAILABLE;
              else if (r === 6 && c === 11) value = -400;
            }
            if (!coarse && fd.layer === 'surface-lcl-msl') {
              flags = STATUS_VALID | CLOUD_HILLS | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT);
              if (r === 6 && c === 12) value = 500;
              if (r === 6 && c === 13) value = sub === 0 ? 700 : 1800;
            }
            if (!coarse && fd.layer === 'wind-gust-10m' && r === 6 && c === 14) value = 20.25;
            view.setUint16(i * 3, Math.max(0, Math.min(65535, Math.round(value * fd.scale) + fd.offset)), true);
            view.setUint8(i * 3 + 2, flags);
          }
          map.set(id, toBytePlanes(bytes, 3));
        }
      }
      return map;
    }
  };

  const params1 = { ...common, nativeGrid: grid, fineGrid, frames: localFrames };
  const encoded1: Uint8Array[] = [];
  const capture1 = captureRouteFrames(async (_, bytes) => { encoded1.push(bytes!); });
  const whole1 = await buildMapDataXcLattice({ ...params1, provider, capture: capture1 });
  expect(encoded1).toHaveLength(1);
  expect(lclSample(encoded1[0]!, 6 * whole1.columns + 12).minClr).toBe(-2500);
  expect(lclSample(encoded1[0]!, 6 * whole1.columns + 13).minClr).toBeNull();
  for (const [cx, radiusM] of [[9.5, 10_000], [13.5, 12_000]] as const) {
    const origin = { ...gridToGeographic(grid, cx * stride, 6 * stride + centerSub)!, radiusM };
    const raw = await buildMapDataXcLattice({ ...params1, window: origin, provider });
    const copy = await buildMapDataXcLattice({ ...params1, window: origin, provider: unread, readRouteWindow: select(encoded1, grid, 0) });
    expect(data(copy, origin)).toEqual(data(raw, origin));
    for (const checkC of [10, 11, 12, 13, 14]) {
      const pt = gridToGeographic(grid, checkC * stride + centerSub, 6 * stride + centerSub)!;
      const loc = copy.projectToLattice!(pt.lat, pt.lon);
      if (!loc) continue;
      const wc = Math.round(loc.fx), wr = Math.round(loc.fy);
      if (wc < 0 || wc >= copy.columns || wr < 0 || wr >= copy.rows) continue;
      const wi = wr * copy.columns + wc, gi = 6 * whole1.columns + checkC;
      expect(copy.climbMps[wi]).toBe(whole1.climbMps[gi]);
      expect(Number.isNaN(copy.ceilingM[wi]) ? 'NaN' : copy.ceilingM[wi]).toBe(Number.isNaN(whole1.ceilingM[gi]) ? 'NaN' : whole1.ceilingM[gi]);
      expect(copy.hazard[wi]).toBe(whole1.hazard[gi]);
      expect(copy.unavailable[wi]).toBe(whole1.unavailable[gi]);
    }
  }
  expect(whole1.climbMps[6 * whole1.columns + 10]).toBe(0);
  expect(Number.isNaN(whole1.ceilingM[6 * whole1.columns + 10])).toBe(true);
  expect(whole1.unavailable[6 * whole1.columns + 11]).toBe(1);
  expect(whole1.hazard[6 * whole1.columns + 12]).toBe(1);
  expect(whole1.hazard[6 * whole1.columns + 13]).toBe(1);
  expect(whole1.hazard[6 * whole1.columns + 14]).toBe(1);
});

it('preserves canonical parity on node-aligned (N-1)*2+1 regional alpine-lake pyramids, from=1 sub-windows, and all-STATUS_OUTSIDE cells', async () => {
  const regNat: Grid = {
    kind: 'regular-latlon', width: 41, height: 41, earthRadiusM: 6_371_229,
    lon0: 169.5, lat0: -43.5, dx: 0.018, dy: -0.014, wrapLongitude: false
  };
  const regFine: Grid = { ...regNat, width: (regNat.width - 1) * 2 + 1, height: (regNat.height - 1) * 2 + 1, dx: 0.009, dy: -0.007 };
  const nzFrames = [0, 1, 2].map(h => {
    const validMs = Date.UTC(2026, 11, 30, 0 + h);
    return { id: `nz${h}`, validMs, validTime: new Date(validMs).toISOString() };
  });
  const { stride, width, height, cellBytes } = routeGrid(regNat);
  expect(stride).toBe(4);
  expect(cellBytes).toBe(ROUTE_POOLED_BYTES);
  const fineLiftLay = { cols: Math.ceil(Math.ceil(regFine.width / 2) / LIFT_OVERVIEW_TILE_SIZE) };
  const natFieldCols = Math.ceil(regNat.width / FIELD_TILE_SIZE);
  const isLakeShore = (nx: number, ny: number) => nx >= 20 && nx <= 23 && ny >= 20 && ny <= 23;
  const isShoreMount = (nx: number, ny: number) => isLakeShore(nx, ny) && nx === 23;

  const regProvider: MapDataChunkProvider = {
    async readFrame(id) {
      const fields = [OVERVIEW_TERRAIN_FIELD, ...ROUTE_FIELDS].map(layer => {
        const { scale, offset } = layer === OVERVIEW_TERRAIN_FIELD ? OVERVIEW_TERRAIN_ENCODING : FIELD_ENCODINGS[layer]!;
        return { layer, scale, offset, levels: [{ stride: 1 }, { stride: 2 }, { stride: 4 }], shards: [] };
      });
      return {
        version: 6, frame: id, levels: 1, tileSize: 16, fineTileSize: 64, wind: [], fine: [],
        lift: [{ stride: 2, shards: [] }], overview: [{ stride: 2, shards: [] }], fields
      };
    },
    async readSpans(frame, kind, _, size, spans) {
      const map = new Map<number, Uint8Array>();
      for (const { start, count } of spans) for (let id = start; id < start + count; id++) {
        if (kind === 'lift-2') {
          const raw = new Uint8Array(size), view = new DataView(raw.buffer);
          const tx = (id % fineLiftLay.cols) * LIFT_OVERVIEW_TILE_SIZE, ty = Math.floor(id / fineLiftLay.cols) * LIFT_OVERVIEW_TILE_SIZE;
          for (let i = 0; i < LIFT_OVERVIEW_TILE_SIZE ** 2; i++) {
            const lx = tx + (i % LIFT_OVERVIEW_TILE_SIZE), ly = ty + Math.floor(i / LIFT_OVERVIEW_TILE_SIZE);
            if (lx <= 3) {
              view.setUint8(i * 6 + 4, STATUS_OUTSIDE);
            } else if (isLakeShore(lx, ly) && !isShoreMount(lx, ly)) {
              view.setUint16(i * 6, encodeLift(710), true);
              view.setUint16(i * 6 + 2, encodeLift(0), true);
              view.setUint8(i * 6 + 4, STATUS_NO_LIFT);
            } else {
              const gnd = isShoreMount(lx, nyFromLy(ly)) && frame.frame === 'nz0' && ly <= 22 ? 1500 : isShoreMount(lx, ly) ? 1030 : 650;
              const msl = isShoreMount(lx, ly) ? 2050 : 2200;
              view.setUint16(i * 6, encodeLift(msl), true);
              view.setUint16(i * 6 + 2, encodeLift(msl - gnd), true);
              view.setUint8(i * 6 + 4, STATUS_VALID);
            }
          }
          map.set(id, toBytePlanes(raw, 6));
        } else if (kind.startsWith('overview-')) {
          const tiles = windOverviewLayout(regNat, 2).tiles;
          const top = Math.floor(id / tiles) === WIND_LIFT_MODE;
          map.set(id, encodeOverviewMode(
            new Float32Array(WIND_OVERVIEW_CELLS).fill(top ? 2.5 : 1.5),
            new Float32Array(WIND_OVERVIEW_CELLS).fill(top ? -0.5 : 0.5),
            new Uint8Array(WIND_OVERVIEW_CELLS).fill(STATUS_VALID)
          ));
        } else {
          const fd = frame.fields!.find(f => kind === 'field-' + f.layer)!;
          const coarse = id >= fieldLayout(regNat, 1).total;
          const raw = new Uint8Array(size), view = new DataView(raw.buffer);
          const tx = (id % natFieldCols) * FIELD_TILE_SIZE, ty = Math.floor(id / natFieldCols) * FIELD_TILE_SIZE;
          for (let i = 0; i < FIELD_TILE_SIZE ** 2; i++) {
            const nx = tx + (i % FIELD_TILE_SIZE), ny = ty + Math.floor(i / FIELD_TILE_SIZE);
            let val = values[fd.layer as keyof typeof values], fl = nx <= 3 ? STATUS_OUTSIDE : STATUS_VALID;
            if (fl === STATUS_VALID) {
              if (fd.layer === OVERVIEW_TERRAIN_FIELD) val = isShoreMount(nx, ny) ? 1030 : isLakeShore(nx, ny) ? 710 : 650;
              else if (fd.layer === 'thermal-velocity') val = coarse ? 0.12 : isShoreMount(nx, ny) ? 2.2 : isLakeShore(nx, ny) ? 0 : 2.0;
              else if (fd.layer === 'surface-lcl-msl') {
                if (isShoreMount(nx, ny)) { val = 2050; fl = STATUS_VALID | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT) | CLOUD_LAND; }
                else if (isLakeShore(nx, ny)) { val = 1080; fl = STATUS_VALID | CLOUD_HILLS | CLOUD_LAND; }
                else { val = 2200; fl = STATUS_VALID | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT) | CLOUD_LAND; }
              }
            }
            view.setUint16(i * 3, Math.round(val * fd.scale) + fd.offset, true);
            view.setUint8(i * 3 + 2, fl);
          }
          map.set(id, toBytePlanes(raw, 3));
        }
      }
      return map;
    }
  };
  function nyFromLy(ly: number) { return ly; }

  const params = { model: 'wrf-nz-alps-1p5km', buildId: 'nz-v3', localSolarDate: '2026-12-30', nativeGrid: regNat, fineGrid: regFine, frames: nzFrames };
  const encoded: Uint8Array[] = [];
  const capture = captureRouteFrames(async (_, bytes) => {
    expect(bytes?.length).toBe(width * height * cellBytes);
    encoded.push(bytes!);
  });
  const whole = await buildMapDataXcLattice({ ...params, provider: regProvider, capture });
  expect(encoded).toHaveLength(3);
  expect(whole.covered[5 * whole.columns + 0]).toBe(0);
  const shoreWhole = 5 * whole.columns + 5;
  expect(whole.land[shoreWhole]).toBe(1);
  expect(whole.climbMps[shoreWhole]).toBeGreaterThan(1.0);
  expect(whole.ceilingM[shoreWhole]).toBeGreaterThan(1950);
  expect(whole.hazard[shoreWhole]).toBe(0);

  const origin = { ...gridToGeographic(regNat, 21.5, 21.5)!, radiusM: 25_000 };
  for (const from of [0, 1]) {
    const sel = { ...params, window: origin, frames: nzFrames.slice(from) };
    const raw = await buildMapDataXcLattice({ ...sel, provider: regProvider });
    const copy = await buildMapDataXcLattice({ ...sel, provider: unread, readRouteWindow: select(encoded, regNat, from) });
    const sIdx = raw.rows >> 1 ? (raw.rows >> 1) * raw.columns + (raw.columns >> 1) : 0;
    expect(copy.covered[5 * copy.columns + 0]).toBe(0);
    expect(copy.crestM[sIdx]).toBe(from === 0 ? 1500 : 1030);
    expect(copy.climbMps[sIdx]).toBeGreaterThan(1.0);
    expect(data(copy, origin)).toEqual(data(raw, origin));
    expect(suggestXcRoutes(copy, origin)).toEqual(suggestXcRoutes(raw, origin));
  }

  // Wrapped global node-aligned N*2 x ((M-1)*2+1) grid at -45S across the antimeridian also preserves exact Voronoi & archive parity.
  const gfsNat: Grid = {
    kind: 'regular-latlon', width: 720, height: 17, earthRadiusM: 6_371_229,
    lon0: -180, lat0: -41, dx: 0.5, dy: -0.5, wrapLongitude: true
  };
  const gfsFine: Grid = { ...gfsNat, width: gfsNat.width * 2, height: (gfsNat.height - 1) * 2 + 1, dx: 0.25, dy: -0.25 };
  const gfsEnc: Uint8Array[] = [];
  const gfsProv: MapDataChunkProvider = {
    async readFrame(id) { return source().readFrame(id); },
    async readSpans(frame, kind, shards, size, spans, sig) {
      if (kind !== 'lift-2') return source().readSpans(frame, kind, shards, size, spans, sig);
      const map = new Map<number, Uint8Array>(), cols = Math.ceil(Math.ceil(gfsFine.width / 2) / LIFT_OVERVIEW_TILE_SIZE);
      for (const { start, count } of spans) for (let id = start; id < start + count; id++) {
        const raw = new Uint8Array(size), view = new DataView(raw.buffer), tx = (id % cols) * LIFT_OVERVIEW_TILE_SIZE;
        for (let i = 0; i < LIFT_OVERVIEW_TILE_SIZE ** 2; i++) {
          const lx = tx + (i % LIFT_OVERVIEW_TILE_SIZE);
          if (lx === 10) { view.setUint8(i * 6 + 4, STATUS_OUTSIDE); continue; }
          view.setUint16(i * 6, encodeLift(2600), true);
          view.setUint16(i * 6 + 2, encodeLift(frame.frame === 'nz0' && lx % 3 === 0 ? 1400 : 1900), true);
          view.setUint8(i * 6 + 4, STATUS_VALID);
        }
        map.set(id, toBytePlanes(raw, 6));
      }
      return map;
    }
  };
  const gfsParams = { model: 'gfs', buildId: 'gfs-vor', localSolarDate: '2026-12-30', nativeGrid: gfsNat, fineGrid: gfsFine, frames: nzFrames };
  await buildMapDataXcLattice({ ...gfsParams, provider: gfsProv, capture: captureRouteFrames(async (_, b) => { gfsEnc.push(b!); }) });
  const gfsWin = { lat: -45, lon: 179.5, radiusM: 220_000 };
  for (const from of [0, 1]) {
    const sel = { ...gfsParams, window: gfsWin, frames: nzFrames.slice(from) };
    const raw = await buildMapDataXcLattice({ ...sel, provider: gfsProv });
    const copy = await buildMapDataXcLattice({ ...sel, provider: unread, readRouteWindow: select(gfsEnc, gfsNat, from) });
    expect(data(copy, gfsWin)).toEqual(data(raw, gfsWin));
  }
});
