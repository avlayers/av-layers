import { STATUS_MASK, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { InvalidRouteWeather, ROUTE_CELL_BYTES, ROUTE_POOLED_BYTES } from '@av/contracts/route-weather';
import { decodeLift, encodeLift, FIELD_ENCODINGS, overviewMode, OVERVIEW_TERRAIN_ENCODING, STAR_HAZARD_MISSING, STAR_HAZARD_SHIFT, WIND_LIFT_MODE, WIND_SPEED_SCALE } from '@av/contracts/wind-data';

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
export type Lift = readonly [msl: number, agl: number, status: number, maxGround: number, missing: boolean];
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
  val: null, max: null, crest: null, min: null, st: STATUS_OUTSIDE, cFl: STATUS_OUTSIDE, orFl: 0, tier: 0, haz15: 0, storm: 0, noLift: false
};

const PRESENT = 128, MISSING = 4, EDGE = 8;
const TERRAIN = 9, SCALARS = 12;
const WSTAR = 17, PRECIP = 26, CAPE = 30, NATIVE = 34, INTERIOR = 52;

function writeScalar(view: DataView, at: number, code: number) {
  view.setUint16(at, code, true);
  view.setUint8(at + 2, code >>> 16);
}

export function routeTerrain(cellBytes: number, ground: Float32Array, crest: Float32Array, code: (cell: number) => number) {
  const bytes = new Uint8Array(ground.length * cellBytes), view = new DataView(bytes.buffer);
  for (let cell = 0; cell < ground.length; cell++) {
    const pos = cell * cellBytes + TERRAIN;
    if (cellBytes === ROUTE_CELL_BYTES) writeScalar(view, pos, code(cell));
    else {
      view.setFloat32(pos, ground[cell]!, true);
      view.setFloat32(pos + 4, crest[cell]!, true);
    }
  }
  return bytes;
}

function writeWind(view: DataView, at: number, [u, v, status]: Wind) {
  view.setInt16(at, Math.round(u * WIND_SPEED_SCALE), true);
  view.setInt16(at + 2, Math.round(v * WIND_SPEED_SCALE), true);
  view.setUint8(at + 4, status);
}

export function writeRouteCell(
  view: DataView, cell: number, [msl, agl, status, maxGround, missing]: Lift,
  mid: Wind, top: Wind, cellBytes: number, edge: boolean
) {
  const pos = cell * cellBytes;
  view.setUint8(pos, PRESENT | status | (missing ? MISSING : 0) | (edge ? EDGE : 0));
  view.setUint16(pos + 1, encodeLift(msl), true);
  view.setUint16(pos + 3, encodeLift(agl), true);
  // Fine heights are integer metres. Their difference fits exactly, including -Infinity for no covered texel.
  view.setFloat32(pos + 5, maxGround, true);
  writeWind(view, pos + cellBytes - 10, mid);
  writeWind(view, pos + cellBytes - 5, top);
}

export function writeNativeScalar(view: DataView, cell: number, field: number, code: number) {
  writeScalar(view, cell * ROUTE_CELL_BYTES + SCALARS + field * 3, code);
}

// Extrema are individual input codes. A fallback mean, however, requires the full double.
function writeExtreme(view: DataView, at: number, layer: RouteField, sample: FootprintSample, value = sample.max) {
  const { scale, offset } = FIELD_ENCODINGS[layer]!;
  if (value !== null) view.setUint16(at, Math.round(value * scale) + offset, true);
  view.setUint8(at + 2, sample.st | (value === null ? MISSING : 0));
}

export function writePooledScalars(view: DataView, cell: number, thermal: FootprintSample, precip: FootprintSample, cape: FootprintSample) {
  const pos = cell * ROUTE_POOLED_BYTES;
  view.setFloat64(pos + WSTAR, thermal.val ?? NaN, true);
  view.setUint8(pos + WSTAR + 8, thermal.st | thermal.orFl);
  writeExtreme(view, pos + PRECIP, 'precip-rate', precip);
  view.setUint8(pos + PRECIP + 3, precip.storm);
  writeExtreme(view, pos + CAPE, 'cape-jkg', cape);
}

export function writeHazards(view: DataView, cell: number, native: boolean, lcl: FootprintSample, star: FootprintSample, gust: FootprintSample) {
  const at = cell * ROUTE_POOLED_BYTES + (native ? NATIVE : INTERIOR);
  view.setFloat64(at, lcl.val ?? NaN, true);
  writeExtreme(view, at + 8, 'surface-lcl-msl', lcl, lcl.min);
  view.setUint8(at + 11, lcl.cFl);
  view.setUint8(at + 12, lcl.orFl);
  view.setUint8(at + 13, lcl.tier);
  view.setUint8(at + 14, star.st | star.haz15 << STAR_HAZARD_SHIFT | (star.orFl & STAR_HAZARD_MISSING) | (star.noLift ? 128 : 0));
  writeExtreme(view, at + 15, 'wind-gust-10m', gust);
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
      const { st, max: min } = extreme(at + 8, 'surface-lcl-msl');
      return { ...EMPTY_SAMPLE, st, val: value(at, st), min, cFl: view.getUint8(at + 11), orFl: view.getUint8(at + 12), tier: view.getUint8(at + 13) };
    })],
    ['star-rating', field(hazard + 14, at => {
      const flags = view.getUint8(at);
      return { ...EMPTY_SAMPLE, st: flags & STATUS_MASK, haz15: flags >> STAR_HAZARD_SHIFT & 15, orFl: flags & STAR_HAZARD_MISSING, noLift: Boolean(flags & 128) };
    })],
    ['wind-gust-10m', field(hazard + 15, at => ({ ...EMPTY_SAMPLE, ...extreme(at, 'wind-gust-10m') }))]
  ]);
  return { terrain, fields };
}

export function routeInputs(bytes: Uint8Array, cellBytes = ROUTE_CELL_BYTES) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const scalar = (index: number, { scale, offset }: { scale: number; offset: number }): RouteScalar => ({
    scale, offset, code(cell) {
      const pos = cell * ROUTE_CELL_BYTES + index;
      return view.getUint16(pos, true) | view.getUint8(pos + 2) << 16;
    }
  });
  const { terrain, fields } = cellBytes === ROUTE_POOLED_BYTES ? pooledInputs(view) : {
    terrain: scalar(TERRAIN, OVERVIEW_TERRAIN_ENCODING),
    fields: new Map(ROUTE_FIELDS.map((layer, i) => [layer, scalar(SCALARS + 3 * i, FIELD_ENCODINGS[layer]!)]))
  };
  return {
    terrain, fields,
    lift(cell: number): Lift | undefined {
      const pos = cell * cellBytes, flags = view.getUint8(pos);
      if (!flags) return;
      const status = flags & STATUS_MASK, missing = Boolean(flags & MISSING);
      const msl = decodeLift(view.getUint16(pos + 1, true)), agl = decodeLift(view.getUint16(pos + 3, true));
      const crest = view.getFloat32(pos + 5, true);
      if ((flags & ~(STATUS_MASK | MISSING | (cellBytes === ROUTE_POOLED_BYTES ? EDGE : 0))) !== PRESENT || (status === STATUS_UNAVAILABLE && !missing)
        || ((status === STATUS_VALID || status === STATUS_NO_LIFT) && crest < msl - agl)
        || (!(missing && crest === -Infinity) && (!Number.isInteger(crest) || Math.abs(crest) > 65535))) {
        throw new InvalidRouteWeather('Bad route lift');
      }
      return [msl, agl, status, crest, missing];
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
