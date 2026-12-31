import { STATUS_MASK, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { InvalidRouteWeather, ROUTE_CELL_BYTES, ROUTE_POOLED_BYTES, type RouteWeatherVersion } from '@av/contracts/route-weather';
import { decodeLift, encodeLift, FIELD_ENCODINGS, overviewMode, OVERVIEW_TERRAIN_ENCODING, STAR_HAZARD_MAX, STAR_HAZARD_MISSING, STAR_HAZARD_SHIFT, WIND_LIFT_MODE, WIND_SPEED_SCALE } from '@av/contracts/wind-data';

// Cell layout for route weather. Version the prefix before changing field order, scale or offset.
// Preserve the native codes and flags for decisions made in the selected window.
// Both layouts start with 9 bytes of fine lift and end with 10 bytes of mid-BL and lift-top wind.
// Native cells store terrain and six scalar codes. Larger XC footprints store exact pooled inputs
// for both hazard resolutions. Only the request knows whether it touches the coverage edge.
export const ROUTE_FIELDS = ['thermal-velocity', 'surface-lcl-msl', 'star-rating', 'precip-rate', 'wind-gust-10m', 'cape-jkg'] as const;
/** 500 m AGL overview mode (`overviewMode(500)`): mid-BL & valley-glide transport wind. */
export const WIND_500M_AGL_MODE = overviewMode(500);
if (!Number.isInteger(WIND_500M_AGL_MODE) || WIND_500M_AGL_MODE < 0 || WIND_500M_AGL_MODE === WIND_LIFT_MODE) {
  throw new Error(`Unsupported 500 m AGL overview wind mode: ${WIND_500M_AGL_MODE}`);
}
export type RouteField = (typeof ROUTE_FIELDS)[number];
/** `minGround`, the cell's lowest fine ground, is NaN where the source holds none (route weather `v3`). */
export type Lift = readonly [msl: number, agl: number, status: number, maxGround: number, missing: boolean, minGround?: number];
export type Wind = readonly [u: number, v: number, status: number];
export interface RouteScalar {
  readonly scale: number;
  readonly offset: number;
  code(cell: number): number;
}

export interface FootprintSample {
  readonly val: number | null;
  readonly max: number | null;
  readonly crest: number | null;
  readonly min: number | null;
  readonly minClr: number | null;
  readonly st: number;
  readonly cFl: number;
  readonly orFl: number;
  readonly tier: number;
  readonly haz15: number;
  readonly storm: number;
  readonly noLift: boolean;
}

export interface PooledScalar { sample(cell: number): FootprintSample }
export const EMPTY_SAMPLE: FootprintSample = {
  val: null, max: null, crest: null, min: null, minClr: null, st: STATUS_OUTSIDE, cFl: STATUS_OUTSIDE, orFl: 0, tier: 0, haz15: 0, storm: 0, noLift: false
};

const PRESENT = 128, EDGE = 8;
export const MISSING = 4, STAR_NO_LIFT = 128;
export const TERRAIN = 9, SCALARS = 12, SCALAR_BYTES = 3;
export const WSTAR = 17, PRECIP = 26, CAPE = 30, NATIVE = 34, INTERIOR = 52;
// Byte offsets within either pooled hazard record.
export const LCL_MIN = 8, LCL_FLAGS = 11, LCL_SUPPORT = 12, LCL_TIER = 13, STAR = 14, GUST = 15;

function writeWind(view: DataView, at: number, [u, v, status]: Wind) {
  view.setInt16(at, Math.round(u * WIND_SPEED_SCALE), true);
  view.setInt16(at + 2, Math.round(v * WIND_SPEED_SCALE), true);
  view.setUint8(at + 4, status);
}

// `v4` stores the crest and the lowest ground as whole metres in Int16, `NO_GROUND` where the crest is missing.
const NO_GROUND = -32768;
/** Ground a `v4` cell can't hold: the writer withdraws the copy (`capture-route.ts`). */
export class RouteGroundRange extends RangeError {}
const groundCode = (m: number) => {
  if (!(m > NO_GROUND && m <= 32767) || !Number.isInteger(m)) throw new RouteGroundRange('Route ground out of range');
  return m;
};

export function writeRouteCell(
  view: DataView, cell: number, [msl, agl, status, maxGround, missing, minGround = NaN]: Lift,
  mid: Wind, top: Wind, cellBytes: number, edge: boolean, version: RouteWeatherVersion = 'v4'
) {
  const pos = cell * cellBytes;
  view.setUint8(pos, PRESENT | status | (missing ? MISSING : 0) | (edge ? EDGE : 0));
  view.setUint16(pos + 1, encodeLift(msl), true);
  view.setUint16(pos + 3, encodeLift(agl), true);
  if (version === 'v3') view.setFloat32(pos + 5, maxGround, true);
  else if (maxGround === -Infinity) { view.setInt16(pos + 5, NO_GROUND, true); view.setInt16(pos + 7, NO_GROUND, true); }
  else {
    // The lowest ground never lies above the cell's own ground or crest.
    const known = status === STATUS_VALID || status === STATUS_NO_LIFT;
    const low = Math.min(Number.isFinite(minGround) ? Math.round(minGround) : maxGround, maxGround, known ? msl - agl : Infinity);
    view.setInt16(pos + 5, groundCode(maxGround), true);
    view.setInt16(pos + 7, groundCode(low), true);
  }
  writeWind(view, pos + cellBytes - 10, mid);
  writeWind(view, pos + cellBytes - 5, top);
}

function pooledInputs(view: DataView) {
  // Empty footprints are outside. Populated footprints carry the original corner test.
  let edge = false;
  for (let pos = 0; pos < view.byteLength; pos += ROUTE_POOLED_BYTES) {
    const flags = view.getUint8(pos);
    if (!flags || flags & EDGE) { edge = true; break; }
  }
  const hazard = edge ? NATIVE : INTERIOR;
  const value = (at: number, status: number) => {
    const v = view.getFloat64(at, true);
    if (Number.isNaN(v) && status !== STATUS_VALID) return null;
    if (!Number.isFinite(v)) throw new InvalidRouteWeather('Bad route mean');
    return v;
  };
  const extreme = (at: number, layer: RouteField) => {
    const { scale, offset } = FIELD_ENCODINGS[layer]!, flags = view.getUint8(at + 2);
    if (flags === MISSING || flags & ~(STATUS_MASK | MISSING)) throw new InvalidRouteWeather('Bad route extreme');
    return { st: flags & STATUS_MASK, max: flags & MISSING ? null : (view.getUint16(at, true) - offset) / scale };
  };
  const field = (offset: number, read: (at: number) => FootprintSample): PooledScalar => ({
    sample(cell) { return read(cell * ROUTE_POOLED_BYTES + offset); }
  });
  const terrain = field(TERRAIN, at => {
    const val = view.getFloat32(at, true), crest = view.getFloat32(at + 4, true);
    if ((!Number.isNaN(val) && (!Number.isFinite(val) || val > crest)) || (crest !== -Infinity && !Number.isFinite(crest))) {
      throw new InvalidRouteWeather('Bad route terrain');
    }
    return { ...EMPTY_SAMPLE, st: Number.isNaN(val) ? STATUS_OUTSIDE : STATUS_VALID, val, crest };
  });
  const fields = new Map<RouteField, PooledScalar>([
    ['thermal-velocity', field(WSTAR, at => {
      const flags = view.getUint8(at + 8);
      return { ...EMPTY_SAMPLE, st: flags & STATUS_MASK, val: value(at, flags & STATUS_MASK), orFl: flags & ~STATUS_MASK };
    })],
    ['precip-rate', field(PRECIP, at => ({ ...EMPTY_SAMPLE, ...extreme(at, 'precip-rate'), storm: view.getUint8(at + 3) }))],
    ['cape-jkg', field(CAPE, at => ({ ...EMPTY_SAMPLE, ...extreme(at, 'cape-jkg') }))],
    ['surface-lcl-msl', field(NATIVE, at => {
      const { st, max: min } = extreme(at + LCL_MIN, 'surface-lcl-msl');
      const clr = view.getFloat32(at + (INTERIOR - NATIVE), true);
      if (!Number.isNaN(clr) && !Number.isFinite(clr)) throw new InvalidRouteWeather('Bad route clearance');
      return {
        ...EMPTY_SAMPLE, st, val: value(at, st), min, minClr: Number.isNaN(clr) ? null : clr,
        cFl: view.getUint8(at + LCL_FLAGS), orFl: view.getUint8(at + LCL_SUPPORT), tier: view.getUint8(at + LCL_TIER)
      };
    })],
    ['star-rating', field(hazard + STAR, at => {
      const flags = view.getUint8(at);
      return { ...EMPTY_SAMPLE, st: flags & STATUS_MASK, haz15: flags >> STAR_HAZARD_SHIFT & STAR_HAZARD_MAX, orFl: flags & STAR_HAZARD_MISSING, noLift: Boolean(flags & STAR_NO_LIFT) };
    })],
    ['wind-gust-10m', field(hazard + GUST, at => ({ ...EMPTY_SAMPLE, ...extreme(at, 'wind-gust-10m') }))]
  ]);
  return { terrain, fields };
}

export function routeInputs(bytes: Uint8Array, cellBytes = ROUTE_CELL_BYTES, version: RouteWeatherVersion = 'v4') {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const scalar = (index: number, { scale, offset }: { scale: number; offset: number }): RouteScalar => ({
    scale, offset, code(cell) {
      const pos = cell * ROUTE_CELL_BYTES + index;
      return view.getUint16(pos, true) | view.getUint8(pos + 2) << 16;
    }
  });
  const { terrain, fields } = cellBytes === ROUTE_POOLED_BYTES ? pooledInputs(view) : {
    terrain: scalar(TERRAIN, OVERVIEW_TERRAIN_ENCODING),
    fields: new Map(ROUTE_FIELDS.map((layer, i) => [layer, scalar(SCALARS + SCALAR_BYTES * i, FIELD_ENCODINGS[layer]!)]))
  };
  return {
    terrain, fields,
    lift(cell: number): Lift | undefined {
      const pos = cell * cellBytes, flags = view.getUint8(pos);
      if (!flags) return;
      const status = flags & STATUS_MASK, missing = Boolean(flags & MISSING);
      const msl = decodeLift(view.getUint16(pos + 1, true)), agl = decodeLift(view.getUint16(pos + 3, true));
      const v4 = version === 'v4', crest = v4 ? view.getInt16(pos + 5, true) : view.getFloat32(pos + 5, true);
      const low = v4 ? view.getInt16(pos + 7, true) : NaN;
      if ((flags & ~(STATUS_MASK | MISSING | (cellBytes === ROUTE_POOLED_BYTES ? EDGE : 0))) !== PRESENT || (status === STATUS_UNAVAILABLE && !missing)
        || ((status === STATUS_VALID || status === STATUS_NO_LIFT) && crest < msl - agl)
        || (!(missing && crest === -Infinity) && (!Number.isInteger(crest) || Math.abs(crest) > 65535))
        || (v4 && (crest === NO_GROUND ? low !== NO_GROUND || !missing : low === NO_GROUND || low > crest))) {
        throw new InvalidRouteWeather('Bad route lift');
      }
      if (v4 && crest === NO_GROUND) return [msl, agl, status, -Infinity, missing, NaN];
      return [msl, agl, status, crest, missing, low];
    },
    wind(cell: number, mode: number): Wind {
      const off = mode === WIND_LIFT_MODE ? 5 : mode === WIND_500M_AGL_MODE ? 10 : 0;
      if (!off) throw new RangeError(`Unsupported route wind mode: ${mode}`);
      const at = (cell + 1) * cellBytes - off;
      const u = view.getInt16(at, true), v = view.getInt16(at + 2, true), status = view.getUint8(at + 4);
      if (status > STATUS_MASK || u === -32768 || v === -32768 || (status !== STATUS_VALID && (u || v))) throw new InvalidRouteWeather('Bad route wind');
      return [u / WIND_SPEED_SCALE, v / WIND_SPEED_SCALE, status];
    }
  };
}
