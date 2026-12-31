import { ROUTE_CELL_BYTES, ROUTE_POOLED_BYTES } from '@av/contracts/route-weather';
import {
  FIELD_ENCODINGS, OVERVIEW_TERRAIN_ENCODING, OVERVIEW_TERRAIN_FIELD,
  STAR_HAZARD_MISSING, STAR_HAZARD_SHIFT, WIND_LIFT_MODE, type TileMask, type WindFrame
} from '@av/contracts/wind-data';
import {
  CAPE, GUST, INTERIOR, LCL_FLAGS, LCL_MIN, LCL_SUPPORT, LCL_TIER, MISSING, NATIVE, PRECIP,
  ROUTE_FIELDS, RouteGroundRange, SCALAR_BYTES, SCALARS, STAR, STAR_NO_LIFT, TERRAIN, WIND_500M_AGL_MODE, WSTAR, writeRouteCell,
  type FootprintSample, type Lift, type RouteField, type Wind
} from './route-inputs.ts';

interface CaptureFieldLevel {
  readonly scale: number;
  readonly offset: number;
  readonly stride: number;
  readonly width: number;
  readonly height: number;
  readonly columns: number;
  readonly mask: TileMask | null;
  readonly baseChunk: number;
  readonly chunks: ReadonlyMap<number, Uint8Array>;
  readonly cache: Map<number, DataView>;
}

interface CaptureNativeInputs {
  readonly frame: WindFrame;
  readonly fields: ReadonlyMap<RouteField, CaptureFieldLevel>;
  readonly interior?: ReadonlyMap<RouteField, CaptureFieldLevel>;
  readonly failure?: Error;
  edge(c: number, r: number): boolean;
  wind(cell: number, mode: number, nx: number, ny: number): Wind;
}

function writeScalar(view: DataView, at: number, code: number) {
  view.setUint16(at, code, true);
  view.setUint8(at + 2, code >>> 16);
}

function routeTerrain(cellBytes: number, ground: Float32Array, crest: Float32Array, code: (cell: number) => number) {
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

function writeNativeScalar(view: DataView, cell: number, field: number, code: number) {
  writeScalar(view, cell * ROUTE_CELL_BYTES + SCALARS + field * SCALAR_BYTES, code);
}

function writeExtreme(view: DataView, at: number, layer: RouteField, sample: FootprintSample, value = sample.max) {
  const { scale, offset } = FIELD_ENCODINGS[layer]!;
  if (value !== null) view.setUint16(at, Math.max(0, Math.min(65535, Math.round(value * scale) + offset)), true);
  view.setUint8(at + 2, sample.st | (value === null ? MISSING : 0));
}

function writePooledScalars(view: DataView, cell: number, thermal: FootprintSample, precip: FootprintSample, cape: FootprintSample) {
  const pos = cell * ROUTE_POOLED_BYTES;
  view.setFloat64(pos + WSTAR, thermal.val ?? NaN, true);
  view.setUint8(pos + WSTAR + 8, thermal.st | thermal.orFl);
  writeExtreme(view, pos + PRECIP, 'precip-rate', precip);
  view.setUint8(pos + PRECIP + 3, precip.storm);
  writeExtreme(view, pos + CAPE, 'cape-jkg', cape);
}

function writeHazards(view: DataView, cell: number, native: boolean, lcl: FootprintSample, star: FootprintSample, gust: FootprintSample) {
  const at = cell * ROUTE_POOLED_BYTES + (native ? NATIVE : INTERIOR);
  if (native) {
    view.setFloat64(at, lcl.val ?? NaN, true);
    writeExtreme(view, at + LCL_MIN, 'surface-lcl-msl', lcl, lcl.min);
    view.setUint8(at + LCL_FLAGS, lcl.cFl);
    view.setUint8(at + LCL_SUPPORT, lcl.orFl);
    view.setUint8(at + LCL_TIER, lcl.tier);
  } else {
    view.setFloat32(at, lcl.minClr ?? NaN, true);
  }
  view.setUint8(at + STAR, star.st | star.haz15 << STAR_HAZARD_SHIFT | (star.orFl & STAR_HAZARD_MISSING) | (star.noLift ? STAR_NO_LIFT : 0));
  writeExtreme(view, at + GUST, 'wind-gust-10m', gust);
}

/**
 * Stage complete XC frames in forecast order. Every frame may start a route window, so terrain and the
 * selected wind, lift and scalar strides must agree. Undefined withdraws the entire copy on the first mismatch, and so
 * does ground the `v4` cell can't hold: the XC file is still written.
 */
export function captureRouteFrames(save: (index: number, bytes: Uint8Array | undefined, error?: unknown) => Promise<void>) {
  let supported = true, layout: string | undefined, template: Uint8Array | undefined;
  const withdraw = (index: number, failure?: Error) => {
    supported = false;
    return { write: undefined, pooled: undefined, save: () => save(index, undefined, failure) };
  };
  return (
    index: number, columns: number, cellBytes: number, ground: Float32Array, crest: Float32Array,
    terrain?: CaptureFieldLevel, inputs?: CaptureNativeInputs,
    readCode?: (f: CaptureFieldLevel, lx: number, ly: number) => number
  ) => {
    if (!supported) return;
    if (inputs?.failure) return withdraw(index, inputs.failure);
    if (!inputs || !terrain || !readCode || terrain.stride !== 1
      || terrain.scale !== OVERVIEW_TERRAIN_ENCODING.scale || terrain.offset !== OVERVIEW_TERRAIN_ENCODING.offset) return withdraw(index);
    const { frame, fields, wind, interior, edge } = inputs;
    const key = JSON.stringify([frame.fields?.find(fd => fd.layer === OVERVIEW_TERRAIN_FIELD), frame.lift.map(l => l.stride), frame.overview?.map(l => l.stride)]);
    layout ??= key;
    if (layout !== key || !frame.overview?.length || !ROUTE_FIELDS.every(layer => {
      const reader = fields.get(layer), enc = FIELD_ENCODINGS[layer]!;
      return reader && (interior || reader.stride === 1) && reader.scale === enc.scale && reader.offset === enc.offset;
    })) return withdraw(index);
    template ??= routeTerrain(cellBytes, ground, crest, cell => readCode(terrain, cell % columns, Math.floor(cell / columns)));
    const bytes = template.slice(), output = new DataView(bytes.buffer);
    const scalars = ROUTE_FIELDS.map(layer => fields.get(layer)!);
    let unsupported = false;
    return {
      write(cell: number, lift: Lift, nx: number, ny: number, c: number, r: number) {
        if (unsupported) return;
        if (!interior) {
          for (let i = 0; i < scalars.length; i++) writeNativeScalar(output, cell, i, readCode(scalars[i]!, nx, ny));
        }
        try {
          writeRouteCell(output, cell, lift, wind(cell, WIND_500M_AGL_MODE, nx, ny), wind(cell, WIND_LIFT_MODE, nx, ny),
            cellBytes, !!interior && edge(c, r));
        } catch (err) {
          if (!(err instanceof RouteGroundRange)) throw err;
          unsupported = true;
          supported = false;
        }
      },
      pooled: interior && ((cell: number, lcl: FootprintSample, star: FootprintSample, gust: FootprintSample,
        thermal: FootprintSample, precip: FootprintSample, cape: FootprintSample, sample: (field: CaptureFieldLevel) => FootprintSample) => {
        writePooledScalars(output, cell, thermal, precip, cape);
        writeHazards(output, cell, true, lcl, star, gust);
        writeHazards(output, cell, false, lcl, sample(interior.get('star-rating')!), sample(interior.get('wind-gust-10m')!));
      }),
      save: () => save(index, unsupported ? undefined : bytes)
    };
  };
}

export type RouteFrameCapture = ReturnType<typeof captureRouteFrames>;
