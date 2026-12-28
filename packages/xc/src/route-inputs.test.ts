import { expect, it } from 'vitest';
import { STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { ROUTE_CELL_BYTES } from '@av/contracts/route-weather';
import {
  CLOUD_HILLS, encodeLift, encodeOverviewMode, FIELD_ENCODINGS, FIELD_TILE_SIZE, LIFT_OVERVIEW_TILE_SIZE,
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
            const flags = fd.layer === 'surface-lcl-msl' && x < 2 ? CLOUD_HILLS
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

function data(lattice: XcLattice) {
  return { ...lattice, projectToLattice: lattice.projectToLattice!(window.lat, window.lon) };
}

it('replays wrapped native inputs through the same window, selected-hour crest and hazard decisions', async () => {
  const encoded: Uint8Array[] = [];
  const capture = captureRouteFrames(async (index, bytes) => {
    expect(index).toBe(encoded.length);
    encoded.push(bytes!);
  });
  await buildMapDataXcLattice({ ...common, provider: source(), capture });
  expect(encoded).toHaveLength(3);
  const unread: MapDataChunkProvider = {
    readFrame() { throw new Error('unexpected descriptor read'); },
    readSpans() { throw new Error('unexpected map read'); }
  };
  for (const from of [0, 1]) {
    const selection = { ...common, frames: frames.slice(from), window };
    const raw = await buildMapDataXcLattice({ ...selection, provider: source() });
    const copy = await buildMapDataXcLattice({
      ...selection, provider: unread, async readRouteWindow(xs, ys) {
        expect(xs[0]!).toBeGreaterThan(xs.at(-1)!);
        return encoded.slice(from).map(bytes => {
          const out = new Uint8Array(xs.length * ys.length * ROUTE_CELL_BYTES);
          let offset = 0;
          for (const y of ys) for (const x of xs) {
            const start = (y * nativeGrid.width + x) * ROUTE_CELL_BYTES;
            out.set(bytes.subarray(start, start + ROUTE_CELL_BYTES), offset);
            offset += ROUTE_CELL_BYTES;
          }
          return out;
        });
      }
    });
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
    ...common, window, provider: unread, async readRouteWindow() { return encoded; }
  })).rejects.toThrow('Incomplete route weather window');
});

it('rejects invalid compact wind or lost crest data', () => {
  const bytes = new Uint8Array(ROUTE_CELL_BYTES), view = new DataView(bytes.buffer);
  bytes[0] = 128;
  view.setFloat32(5, NaN, true);
  bytes[39] = 255;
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
