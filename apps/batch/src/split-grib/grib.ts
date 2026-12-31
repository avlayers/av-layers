import { HOUR_MS } from '@av/contracts/time';
import {
  decodeFieldValues,
  parseFields,
  parseGrid,
  parseProduct,
  sampleFieldValuesAsync,
  type Identification
} from '@azohra/meteo.grib';
import type { J2kDecoderPool } from '@azohra/meteo.grib/j2k-node';
import { normalizeLon } from '@av/contracts';
import { MAX_SPLIT_OBJECT_BYTES, WINDOW_TOLERANCE_HOURS, type SplitSource } from './source.js';
import { decodeCcsdsSamples } from './codec/ccsds.js';
import { readPackingHeader, readStatisticalWindow } from '../grib-metadata.js';

const GRID_TOLERANCE_DEG = { step: 1e-6, origin: 1e-5, endpoint: 1e-4 } as const;
// Sentinel comparison in the source field's units. Limit how far a coarse packing step can mask nearby values (#160).
const SENTINEL_TOLERANCE = { min: 1e-5, max: 0.25 } as const;

export interface DecodedSplitGribField {
  readonly discipline: number;
  readonly identification: Identification;
  readonly grid:
    | {
        readonly kind: 'unstructured';
        readonly numberOfDataPoints: number;
        readonly earthShapeCode: number;
        readonly numberOfGridUsed: number;
        readonly numberOfGridInReference: number;
        readonly uuidOfHGrid: string;
      }
    | {
        readonly kind: 'rotated-latlon';
        readonly numberOfDataPoints: number;
        readonly width: number;
        readonly height: number;
        readonly earthRadiusM: number;
        readonly uvRelativeToGrid: boolean;
      };
  readonly product: {
    readonly templateNumber: number;
    readonly parameterCategory: number;
    readonly parameterNumber: number;
    readonly firstFixedSurfaceType: number;
    readonly firstFixedSurfaceValue: number | null;
    readonly secondFixedSurfaceType: number;
    readonly secondFixedSurfaceValue: number | null;
    readonly coordinateValueCount: number;
    readonly validTimeIso: string;
    readonly startHour: number;
    readonly endHour: number;
    readonly statisticalProcessCode: number | null;
  };
  readonly representation: {
    readonly dataRepresentationTemplateNumber: number;
    readonly codedValueCount: number;
    readonly bitsPerValue: number;
    readonly referenceValue: number;
    readonly binaryScaleFactor: number;
    readonly decimalScaleFactor: number;
    readonly packingError: number;
  };
  readonly expandedBytes: number;
  /** Unnormalized statistical windows retain Float64 values through interval recovery. */
  readonly values: Float32Array | Float64Array;
  readonly missing: Uint8Array;
}

const TIME_UNIT_HOURS: Readonly<Record<number, number>> = {
  0: 1 / 60, // minutes
  1: 1, // hours
  2: 24, // days
  10: 3, // 3 hours
  11: 6, // 6 hours
  12: 12, // 12 hours
  13: 1 / 3600 // seconds
};

/** Decodes a GRIB2 fixed surface value (`scaledValue * 10^-scaleFactor`), or `null` when either octet is missing. */
export function fixedSurfaceValue(scale: number | undefined, value: number | undefined): number | null {
  if (scale === undefined || value === undefined) return null;
  return scale >= 0 ? value / 10 ** scale : value * 10 ** -scale;
}

function parseSection4Metadata(
  section4: Uint8Array,
  referenceTimeIso: string
): DecodedSplitGribField['product'] {
  if (section4.byteLength < 34) {
    throw new Error(`Truncated GRIB2 Section 4 (${section4.byteLength} bytes)`);
  }
  const parsed = parseProduct(section4);
  const coordinateValueCount = parsed.numberOfCoordinateValues;
  const sourceTemplate = parsed.productDefinitionTemplateNumber;
  // 4.1 and 4.11 are 4.0 and 4.8 with three ensemble octets after octet 34; only the control member (perturbation 0) is read.
  const ensemble = sourceTemplate === 1 || sourceTemplate === 11;
  if (sourceTemplate !== 0 && sourceTemplate !== 8 && !ensemble) {
    throw new Error(`Unsupported Split GRIB GRIB2 product definition template 4.${sourceTemplate}`);
  }
  if (parsed.typeOfGeneratingProcess !== (ensemble ? 4 : 2)) {
    throw new Error('Unsupported Split GRIB generating process');
  }
  if (ensemble && parsed.perturbationNumber !== 0) throw new Error('Split GRIB ensemble product is not the control member');
  const templateNumber = sourceTemplate === 1 ? 0 : sourceTemplate === 11 ? 8 : sourceTemplate;
  const extra = ensemble ? 3 : 0;
  const { parameterCategory, parameterNumber } = parsed;
  const timeUnitCode = parsed.indicatorOfUnitOfTimeRange!;
  const unitHours = TIME_UNIT_HOURS[timeUnitCode];
  if (unitHours === undefined) {
    throw new Error(`Unsupported GRIB2 time range unit code ${timeUnitCode}`);
  }
  const startOrValidHours = parsed.forecastTime! * unitHours;
  if (!Number.isFinite(startOrValidHours) || startOrValidHours < 0) {
    throw new Error('Invalid Split GRIB forecast time');
  }

  const firstFixedSurfaceType = parsed.typeOfFirstFixedSurface ?? 255;
  const firstFixedSurfaceValue = fixedSurfaceValue(parsed.scaleFactorOfFirstFixedSurface, parsed.scaledValueOfFirstFixedSurface);
  const secondFixedSurfaceType = parsed.typeOfSecondFixedSurface ?? 255;
  const secondFixedSurfaceValue = fixedSurfaceValue(parsed.scaleFactorOfSecondFixedSurface, parsed.scaledValueOfSecondFixedSurface);

  const refMs = Date.parse(referenceTimeIso);
  if (templateNumber === 0) {
    if (section4.byteLength !== 34 + extra + 4 * coordinateValueCount) throw new Error('Unsupported Split GRIB instantaneous product layout');
    const validTimeIso = new Date(refMs + startOrValidHours * HOUR_MS).toISOString();
    return {
      templateNumber,
      parameterCategory,
      parameterNumber,
      firstFixedSurfaceType,
      firstFixedSurfaceValue,
      secondFixedSurfaceType,
      secondFixedSurfaceValue,
      coordinateValueCount,
      validTimeIso,
      startHour: startOrValidHours,
      endHour: startOrValidHours,
      statisticalProcessCode: null
    };
  }

  // Template 4.8 (or 4.11): Average, accumulation, extreme values
  if (section4.byteLength !== 58 + extra + 4 * coordinateValueCount || section4[41 + extra] !== 1) {
    throw new Error('Split GRIB statistical product requires exactly one time range');
  }
  const window = readStatisticalWindow(section4, extra);
  if (window.missingCount !== 0) throw new Error('Split GRIB statistical interval contains missing samples');
  if (Number.isNaN(window.endMs)) throw new Error('Invalid Split GRIB statistical interval date');
  const validTimeIso = new Date(window.endMs).toISOString();
  if (window.incrementType !== 2 || window.increment !== 0 ||
      (window.incrementUnit !== 255 && TIME_UNIT_HOURS[window.incrementUnit] === undefined)) {
    throw new Error('Unsupported Split GRIB statistical increment');
  }
  const statisticalProcessCode = window.process;
  const statUnitHours = TIME_UNIT_HOURS[window.rangeUnit];
  if (statUnitHours === undefined) {
    throw new Error(`Unsupported GRIB2 statistical time unit code ${window.rangeUnit}`);
  }
  const durationHours = window.rangeLength * statUnitHours;
  const endHour = (window.endMs - refMs) / HOUR_MS;
  const startHour = endHour - durationHours;
  if (durationHours <= 0 || Math.abs(startHour - startOrValidHours) > WINDOW_TOLERANCE_HOURS) {
    throw new Error('Split GRIB statistical endpoints and range length differ');
  }

  return {
    templateNumber,
    parameterCategory,
    parameterNumber,
    firstFixedSurfaceType,
    firstFixedSurfaceValue,
    secondFixedSurfaceType,
    secondFixedSurfaceValue,
    coordinateValueCount,
    validTimeIso,
    startHour,
    endHour,
    statisticalProcessCode
  };
}

function sourceGrid(source: SplitSource, section3: Uint8Array): DecodedSplitGribField['grid'] {
  if (section3.byteLength < 14) throw new Error('Truncated GRIB2 Section 3');
  if (source.upstream.nativeGrid) {
    const s3View = new DataView(section3.buffer, section3.byteOffset, section3.byteLength);
    const gridTemplateNumber = s3View.getUint16(12, false);
    if (gridTemplateNumber !== 101) throw new Error(`Expected GRIB2 grid template 3.101 (unstructured), got 3.${gridTemplateNumber}`);
    if (section3.byteLength !== 35 || section3[5] !== 0 || section3[10] !== 0 || section3[11] !== 0) {
      throw new Error('Unsupported Split GRIB unstructured grid layout');
    }
    const grid = {
      kind: 'unstructured' as const,
      numberOfDataPoints: s3View.getUint32(6, false),
      earthShapeCode: s3View.getUint8(14),
      numberOfGridUsed: s3View.getUint16(15, false) * 256 + s3View.getUint8(17),
      numberOfGridInReference: s3View.getUint8(18),
      uuidOfHGrid: Buffer.from(section3.subarray(19, 35)).toString('hex')
    };
    const native = source.upstream.nativeGrid;
    if (grid.numberOfDataPoints !== native.pointCount || grid.numberOfGridUsed !== native.number ||
        grid.numberOfGridInReference !== 1 || grid.uuidOfHGrid !== native.uuid || grid.earthShapeCode !== 6) {
      throw new Error('Split GRIB native grid identity mismatch');
    }
    return grid;
  }
  if (source.grid.kind !== 'rotated-latlon') throw new Error('Unsupported Split GRIB grid kind');
  let parsed: ReturnType<typeof parseGrid>;
  try { parsed = parseGrid(section3); } catch (error) {
    throw new Error(`Split GRIB rotated grid geometry mismatch: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  const expected = source.grid;
  const lastLat = expected.lat0 + (expected.height - 1) * expected.dy;
  const lastLon = expected.lon0 + (expected.width - 1) * expected.dx;
  if (
    parsed.kind !== 'rotated' ||
    parsed.gridDefinitionTemplateNumber !== 1 ||
    parsed.numberOfDataPoints !== expected.width * expected.height ||
    parsed.ni !== expected.width ||
    parsed.nj !== expected.height ||
    parsed.earthRadiusM !== expected.earthRadiusM ||
    parsed.scanningMode !== 64 ||
    parsed.angleOfRotation !== 0 ||
    Math.abs(parsed.iDirectionIncrement - expected.dx) > GRID_TOLERANCE_DEG.step ||
    Math.abs(parsed.jDirectionIncrement - expected.dy) > GRID_TOLERANCE_DEG.step ||
    Math.abs(parsed.latitudeOfFirstGridPoint - expected.lat0) > GRID_TOLERANCE_DEG.origin ||
    Math.abs(normalizeLon(parsed.longitudeOfFirstGridPoint - expected.lon0)) > GRID_TOLERANCE_DEG.origin ||
    Math.abs(parsed.southPoleLatitude - expected.southPoleLatDeg) > GRID_TOLERANCE_DEG.origin ||
    Math.abs(normalizeLon(parsed.southPoleLongitude - expected.southPoleLonDeg)) > GRID_TOLERANCE_DEG.origin ||
    Math.abs(parsed.latitudeOfLastGridPoint - lastLat) > GRID_TOLERANCE_DEG.endpoint ||
    Math.abs(normalizeLon(parsed.longitudeOfLastGridPoint - lastLon)) > GRID_TOLERANCE_DEG.endpoint
  ) {
    throw new Error('Split GRIB rotated grid geometry mismatch');
  }
  return {
    kind: 'rotated-latlon',
    numberOfDataPoints: parsed.numberOfDataPoints,
    width: parsed.ni,
    height: parsed.nj,
    earthRadiusM: parsed.earthRadiusM,
    uvRelativeToGrid: parsed.uvRelativeToGrid
  };
}

function prepareSplitGribDecode(
  source: SplitSource,
  gribBytes: Uint8Array,
  activeIndices: Uint32Array,
  target?: { values: Float32Array; missing: Uint8Array }
) {
  if (gribBytes.byteLength > MAX_SPLIT_OBJECT_BYTES) throw new Error('Split GRIB object byte length out of bounds');
  const fields = parseFields(gribBytes);
  if (fields.length !== 1) {
    throw new Error(`Expected exactly 1 GRIB2 field in Split GRIB object, found ${fields.length}`);
  }
  const field = fields[0]!;
  const grid = sourceGrid(source, field.section3), pointCount = grid.numberOfDataPoints;
  for (const index of activeIndices) {
    if (index >= pointCount) throw new RangeError(`Active cell index ${index} exceeds Split GRIB grid size ${pointCount}`);
  }
  if (target && (target.values.length !== activeIndices.length || target.missing.length !== activeIndices.length)) {
    throw new RangeError('Split GRIB target length mismatch');
  }

  const id = field.identification;
  const referenceTimeIso = new Date(
    Date.UTC(id.year, id.month - 1, id.day, id.hour, id.minute, id.second)
  ).toISOString();

  const product = parseSection4Metadata(field.section4, referenceTimeIso);

  const s5 = field.section5;
  if (s5.byteLength < 21) {
    throw new Error(`Truncated GRIB2 Section 5 (${s5.byteLength} bytes)`);
  }
  const s5View = new DataView(s5.buffer, s5.byteOffset, s5.byteLength);
  const { codedValueCount, template: drt, referenceValue, binaryScaleFactor, decimalScaleFactor, bitsPerValue, binaryScale, decimalScale } = readPackingHeader(s5);
  if (codedValueCount > pointCount) throw new Error('GRIB2 coded value count exceeds grid point count');
  const packingError = bitsPerValue === 0 ? 0 : 0.5 * binaryScale * decimalScale;
  if (!Number.isFinite(referenceValue) || !Number.isFinite(binaryScale) || !Number.isFinite(decimalScale) || !Number.isFinite(packingError) || packingError < 0) {
    throw new Error('Invalid Split GRIB Section 5 scaling factors');
  }

  const bitmapIndicator = field.section6?.[5] ?? 255;
  if (bitmapIndicator !== 255 && bitmapIndicator !== 0) {
    throw new Error(`Unsupported GRIB2 Section 6 bitmap indicator ${bitmapIndicator}`);
  }
  const bitmap = bitmapIndicator === 0 ? field.section6!.subarray(6) : null;
  // Cumulative present-bit count before each bitmap byte: the coded rank of a present cell.
  let ranks: Uint32Array | null = null, presentCount = pointCount;
  if (bitmap) {
    const fullBytes = pointCount >> 3, tailBits = pointCount & 7;
    if (bitmap.byteLength < fullBytes + (tailBits ? 1 : 0)) throw new Error('Truncated GRIB2 Section 6 bitmap');
    ranks = new Uint32Array(fullBytes + 1);
    for (let i = 0; i < fullBytes; i += 1) ranks[i + 1] = ranks[i]! + POPCOUNT[bitmap[i]!]!;
    presentCount = ranks[fullBytes]! + (tailBits ? POPCOUNT[bitmap[fullBytes]! & (0xff00 >> tailBits) & 0xff]! : 0);
  }
  if (codedValueCount !== presentCount) throw new Error('GRIB2 coded value count differs from grid/bitmap coverage');

  return {
    field, grid, product, s5, s5View, drt, codedValueCount, bitsPerValue, referenceValue, binaryScaleFactor,
    decimalScaleFactor, binaryScale, decimalScale, packingError, bitmap, ranks,
    precise: !target && product.templateNumber === 8
  };
}

const POPCOUNT = Uint8Array.from({ length: 256 }, (_, byte) => {
  let count = 0;
  for (let bits = byte; bits; bits &= bits - 1) count += 1;
  return count;
});

type Prepared = ReturnType<typeof prepareSplitGribDecode>;

/** Present cells of a bitmap field map to their coded rank; absent cells map to -1. */
function codedRank(bitmap: Uint8Array, ranks: Uint32Array, gridIndex: number): number {
  const byte = bitmap[gridIndex >> 3]!, bit = 0x80 >> (gridIndex & 7);
  return byte & bit ? ranks[gridIndex >> 3]! + POPCOUNT[byte & ~((bit << 1) - 1) & 0xff]! : -1;
}

/** Writes masked, non-finite and sentinel values as missing; the sentinel test sees the value before it is stored. */
class SplitGribOutput {
  readonly values: Float32Array | Float64Array;
  readonly missing: Uint8Array;
  private readonly sentinels: readonly number[];
  private readonly tolerance: number;

  constructor(prepared: Prepared, length: number, target: { values: Float32Array; missing: Uint8Array } | undefined,
    sentinel: number | readonly number[] | undefined) {
    this.values = target?.values ?? (prepared.precise ? new Float64Array(length) : new Float32Array(length));
    this.missing = target?.missing ?? new Uint8Array(length);
    this.sentinels = sentinel === undefined ? [] : typeof sentinel === 'number' ? [sentinel] : sentinel;
    this.tolerance = Math.min(SENTINEL_TOLERANCE.max, Math.max(prepared.packingError, SENTINEL_TOLERANCE.min));
  }

  put(slot: number, value: number): void {
    let keep = Number.isFinite(value);
    for (let i = 0; keep && i < this.sentinels.length; i += 1) keep = Math.abs(value - this.sentinels[i]!) > this.tolerance;
    this.values[slot] = keep ? value : NaN;
    this.missing[slot] = keep ? 0 : 1;
  }

  /** Puts the reference value, or missing where the bitmap is unset. */
  putConstant(prepared: Prepared, activeIndices: Uint32Array, value: number): void {
    const { bitmap } = prepared;
    for (let i = 0; i < activeIndices.length; i += 1) {
      const gridIndex = activeIndices[i]!;
      this.put(i, bitmap && !(bitmap[gridIndex >> 3]! & (0x80 >> (gridIndex & 7))) ? NaN : value);
    }
  }
}

function splitGribResult(prepared: Prepared, gribBytes: Uint8Array, output: SplitGribOutput): DecodedSplitGribField {
  return {
    discipline: prepared.field.discipline,
    identification: prepared.field.identification,
    grid: prepared.grid,
    product: prepared.product,
    representation: {
      dataRepresentationTemplateNumber: prepared.drt,
      codedValueCount: prepared.codedValueCount,
      bitsPerValue: prepared.bitsPerValue,
      referenceValue: prepared.referenceValue,
      binaryScaleFactor: prepared.binaryScaleFactor,
      decimalScaleFactor: prepared.decimalScaleFactor,
      packingError: prepared.packingError
    },
    expandedBytes: gribBytes.byteLength,
    values: output.values,
    missing: output.missing
  };
}

function decodePreparedSplitGribField(
  prepared: Prepared,
  gribBytes: Uint8Array,
  activeIndices: Uint32Array,
  target?: { values: Float32Array; missing: Uint8Array },
  sentinel?: number | readonly number[]
): DecodedSplitGribField {
  const { field, s5, s5View, drt, codedValueCount, bitsPerValue, referenceValue, binaryScale, decimalScale, bitmap, ranks, precise } = prepared;
  if (drt !== 0 && drt !== 42) throw new Error(`Unsupported Split GRIB data representation template 5.${drt}`);
  if (drt === 42 && s5.byteLength < 25) throw new Error(`Truncated GRIB2 Section 5.42 (${s5.byteLength} bytes)`);
  const output = new SplitGribOutput(prepared, activeIndices.length, target, sentinel);
  if (bitsPerValue === 0) {
    // ecCodes treats zero-bit 5.0/5.42 fields as the unscaled reference value.
    output.putConstant(prepared, activeIndices, referenceValue);
    return splitGribResult(prepared, gribBytes, output);
  }
  let coded: Uint8Array | Uint32Array | undefined;
  if (drt === 42) {
    const flags = s5View.getUint8(21);
    const blockSize = s5View.getUint8(22);
    const rsi = s5View.getUint16(23, false);
    if (rsi * blockSize + blockSize > Math.max(prepared.grid.numberOfDataPoints, 4096) + 256) {
      throw new Error('Split GRIB CCSDS reference sample interval exceeds grid size');
    }
    coded = codedValueCount === 0 ? new Uint32Array(0)
      : decodeCcsdsSamples(field.section7.subarray(5), { bitsPerSample: bitsPerValue, blockSize, rsi, flags, sampleCount: codedValueCount });
  } else if (!bitmap && bitsPerValue === 8) {
    coded = field.section7.subarray(5);
    if (coded.byteLength < codedValueCount) throw new Error('Truncated GRIB2 simple-packing payload');
  } else if (!bitmap && bitsPerValue === 16 && drt === 0) {
    // MeteoSwiss packs 16 bits: gather the active cells without expanding a million-point mesh.
    const payload = field.section7.subarray(5);
    if (payload.byteLength < 2 * codedValueCount) throw new Error('Truncated GRIB2 simple-packing payload');
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    for (let i = 0; i < activeIndices.length; i += 1) {
      const value = (referenceValue + view.getUint16(2 * activeIndices[i]!) * binaryScale) * decimalScale;
      output.put(i, precise ? value : Math.fround(value));
    }
    return splitGribResult(prepared, gribBytes, output);
  }
  if (coded) {
    // Scale only gathered samples; Float32 outputs see the rounded value, as a Float32 field would hold it.
    for (let i = 0; i < activeIndices.length; i += 1) {
      const gridIndex = activeIndices[i]!, rank = bitmap ? codedRank(bitmap, ranks!, gridIndex) : gridIndex;
      const value = rank < 0 ? NaN : (referenceValue + coded[rank]! * binaryScale) * decimalScale;
      output.put(i, precise ? value : Math.fround(value));
    }
  } else {
    const values = decodeFieldValues(field, { missingValue: NaN }).values;
    for (let i = 0; i < activeIndices.length; i += 1) output.put(i, values[activeIndices[i]!]!);
  }
  return splitGribResult(prepared, gribBytes, output);
}

/** Decode selected native mesh or structured grid cells into caller-owned targets. @internal */
export function decodeSplitGribField(source: SplitSource,
  gribBytes: Uint8Array,
  activeIndices: Uint32Array,
  target?: { values: Float32Array; missing: Uint8Array },
  options?: { readonly sentinel?: number | readonly number[] }
): DecodedSplitGribField {
  const prepared = prepareSplitGribDecode(source, gribBytes, activeIndices, target);
  return decodePreparedSplitGribField(prepared, gribBytes, activeIndices, target, options?.sentinel);
}

/** Largest point count still decoded as a JPEG 2000 region; larger requests decode the whole image. */
export const MAX_REGION_DECODE_POINTS = 4096;

/**
 * JPEG 2000 decoders for sampleFieldValuesAsync. Region decode only pays off for a handful of points: past a few
 * thousand it is slower than a whole-image decode, and on a shard's millions of cells about 200x slower, so larger
 * requests decode the image and gather.
 */
export function j2kSamplingOptions(pool: Pick<J2kDecoderPool, 'decode' | 'decodeSampled'>, points: number) {
  return points <= MAX_REGION_DECODE_POINTS ? { decodeJ2k: pool.decode, decodeJ2kSampled: pool.decodeSampled } : { decodeJ2k: pool.decode };
}

export async function decodeSplitGribFieldAsync(source: SplitSource,
  gribBytes: Uint8Array,
  activeIndices: Uint32Array,
  target?: { values: Float32Array; missing: Uint8Array },
  options?: { readonly sentinel?: number | readonly number[]; readonly j2kPool?: J2kDecoderPool | (() => Promise<J2kDecoderPool>) }
): Promise<DecodedSplitGribField> {
  const prepared = prepareSplitGribDecode(source, gribBytes, activeIndices, target);
  if (prepared.drt === 0 || prepared.drt === 42) {
    return decodePreparedSplitGribField(prepared, gribBytes, activeIndices, target, options?.sentinel);
  }
  if (prepared.drt !== 40 || !options?.j2kPool) {
    throw new Error(`Unsupported Split GRIB data representation template 5.${prepared.drt}`);
  }
  if (prepared.s5.byteLength < 23) {
    throw new Error(`Truncated GRIB2 Section 5.40 (${prepared.s5.byteLength} bytes)`);
  }
  const output = new SplitGribOutput(prepared, activeIndices.length, target, options.sentinel);
  if (prepared.bitsPerValue === 0) {
    output.putConstant(prepared, activeIndices, prepared.referenceValue * prepared.decimalScale);
    return splitGribResult(prepared, gribBytes, output);
  }
  const pool = typeof options.j2kPool === 'function' ? await options.j2kPool() : options.j2kPool;
  const sampled = await sampleFieldValuesAsync(prepared.field, activeIndices, {
    missingValue: NaN,
    ...j2kSamplingOptions(pool, activeIndices.length)
  });
  for (let i = 0; i < activeIndices.length; i += 1) output.put(i, sampled.missingMask?.[i] === 1 ? NaN : sampled.values[i]!);
  return splitGribResult(prepared, gribBytes, output);
}
