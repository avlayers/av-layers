import { expect, it } from 'vitest';
import { STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { gridToGeographic, type Grid } from '@av/contracts/geometry';
import { ROUTE_CELL_BYTES, routeGrid } from '@av/contracts/route-weather';
import {
  CLOUD_CUMULUS, CLOUD_HILLS, CLOUD_TIER_SHIFT, encodeLift, encodeOverviewMode, FIELD_ENCODINGS, FIELD_TILE_SIZE, fieldLayout, LIFT_OVERVIEW_TILE_SIZE,
  OVERVIEW_TERRAIN_ENCODING, OVERVIEW_TERRAIN_FIELD, toBytePlanes, WIND_LIFT_MODE, WIND_OVERVIEW_CELLS, windOverviewLayout
} from '@av/contracts/wind-data';
import { buildMapDataXcLattice, captureRouteFrames, type MapDataChunkProvider, type XcLattice } from './lattice.ts';
import { routeInputs, ROUTE_FIELDS } from './route-inputs.ts';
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

function source(change?: 'terrain' | 'scale' | 'wind' | 'cape'): MapDataChunkProvider {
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
            view.setUint16(i * 6, encodeLift(2700), true);
            view.setUint16(i * 6 + 2, encodeLift(frame.frame === '0' && x % 2 ? 1100 : 2100), true);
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
