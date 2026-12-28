import { STATUS_MASK, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { InvalidRouteWeather, ROUTE_CELL_BYTES } from '@av/contracts/route-weather';
import { decodeLift, encodeLift, FIELD_ENCODINGS, OVERVIEW_TERRAIN_ENCODING, WIND_LIFT_MODE, WIND_SPEED_SCALE } from '@av/contracts/wind-data';

// Cell layout for route-weather/v1. Version the prefix before changing field order, scale or offset.
// Preserve the native codes and flags for decisions made in the selected window.
// 0–8: fine lift, 9–11: terrain, 12–29: the six scalar fields in order, 30–39: mid-BL and lift-top winds.
export const ROUTE_FIELDS = ['thermal-velocity', 'surface-lcl-msl', 'star-rating', 'precip-rate', 'wind-gust-10m', 'cape-jkg'] as const;
export type RouteField = (typeof ROUTE_FIELDS)[number];
export type Lift = readonly [msl: number, agl: number, status: number, maxGround: number, missing: boolean];
export type Wind = readonly [u: number, v: number, status: number];
export interface RouteScalar {
  readonly scale: number;
  readonly offset: number;
  code(cell: number): number;
}

const PRESENT = 128, MISSING = 4;
const TERRAIN = 9, SCALARS = 12, MID = 30, TOP = 35;

function writeScalar(view: DataView, at: number, code: number) {
  view.setUint16(at, code, true);
  view.setUint8(at + 2, code >>> 16);
}

export function routeTerrain(cells: number, code: (cell: number) => number) {
  const bytes = new Uint8Array(cells * ROUTE_CELL_BYTES), view = new DataView(bytes.buffer);
  for (let cell = 0; cell < cells; cell++) writeScalar(view, cell * ROUTE_CELL_BYTES + TERRAIN, code(cell));
  return bytes;
}

function writeWind(view: DataView, at: number, [u, v, status]: Wind) {
  view.setInt16(at, Math.round(u * WIND_SPEED_SCALE), true);
  view.setInt16(at + 2, Math.round(v * WIND_SPEED_SCALE), true);
  view.setUint8(at + 4, status);
}

export function writeRouteCell(
  view: DataView, cell: number, [msl, agl, status, maxGround, missing]: Lift,
  mid: Wind, top: Wind, codes: readonly number[]
) {
  const pos = cell * ROUTE_CELL_BYTES;
  view.setUint8(pos, PRESENT | status | (missing ? MISSING : 0));
  view.setUint16(pos + 1, encodeLift(msl), true);
  view.setUint16(pos + 3, encodeLift(agl), true);
  // Fine heights are integer metres. Their difference fits exactly, including -Infinity for no covered texel.
  view.setFloat32(pos + 5, maxGround, true);
  for (let i = 0; i < ROUTE_FIELDS.length; i++) writeScalar(view, pos + SCALARS + i * 3, codes[i]!);
  writeWind(view, pos + MID, mid);
  writeWind(view, pos + TOP, top);
}

export function routeInputs(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const scalar = (index: number, { scale, offset }: { scale: number; offset: number }): RouteScalar => ({
    scale, offset, code(cell) {
      const pos = cell * ROUTE_CELL_BYTES + index;
      return view.getUint16(pos, true) | view.getUint8(pos + 2) << 16;
    }
  });
  const fields = new Map(ROUTE_FIELDS.map((layer, i) => [layer, scalar(SCALARS + 3 * i, FIELD_ENCODINGS[layer]!)]));
  return {
    terrain: scalar(TERRAIN, OVERVIEW_TERRAIN_ENCODING),
    fields,
    lift(cell: number): Lift | undefined {
      const pos = cell * ROUTE_CELL_BYTES, flags = view.getUint8(pos);
      if (!flags) return;
      const status = flags & STATUS_MASK, missing = Boolean(flags & MISSING);
      const msl = decodeLift(view.getUint16(pos + 1, true)), agl = decodeLift(view.getUint16(pos + 3, true));
      const crest = view.getFloat32(pos + 5, true);
      if ((flags & ~(STATUS_MASK | MISSING)) !== PRESENT || (status === STATUS_UNAVAILABLE && !missing)
        || ((status === STATUS_VALID || status === STATUS_NO_LIFT) && crest < msl - agl)
        || (!(missing && crest === -Infinity) && (!Number.isInteger(crest) || Math.abs(crest) > 65535))) {
        throw new InvalidRouteWeather('Bad route lift');
      }
      return [msl, agl, status, crest, missing];
    },
    wind(cell: number, mode: number): Wind {
      const at = cell * ROUTE_CELL_BYTES + (mode === WIND_LIFT_MODE ? TOP : MID);
      const u = view.getInt16(at, true), v = view.getInt16(at + 2, true), status = view.getUint8(at + 4);
      if (status > STATUS_MASK || u === -32768 || v === -32768 || (status !== STATUS_VALID && (u || v))) throw new InvalidRouteWeather('Bad route wind');
      return [u / WIND_SPEED_SCALE, v / WIND_SPEED_SCALE, status];
    }
  };
}
