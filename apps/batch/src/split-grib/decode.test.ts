import { SPLIT_PRODUCT } from '../../../../tests/model-fixtures.js';
import { splitSource } from './source.js';
import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { recoverSplitGribFlux } from './acquire.js';
import { decodeCcsdsSamples } from './codec/ccsds.js';
import { decodeSplitGribField } from './grib.js';
import { gribMessage, gribSection, signed16, type GribField } from '../../../../tests/sources-grib.js';
import reference from './codec/ccsds-vectors.json' with { type: 'json' };

// Exercise packing and donor extraction on a four-cell native mesh without allocating a full forecast.

const ccsdsOptions = { bitsPerSample: 16, blockSize: 32, rsi: 128, flags: 14, sampleCount: 9 };
// Encoded independently with libaec 1.1.3, including a trailing partial block.
const ccsdsPayload = Buffer.from('103e80a20010022807fffff8', 'hex');

it('decodes a nonconstant libaec reference block without external fixture files', () => {
  expect([...decodeCcsdsSamples(ccsdsPayload, ccsdsOptions)]).toEqual([1000, 1002, 1001, 999, 1005, 1010, 1008, 1007, 1011]);
});

// libaec vectors: zero-block runs and ROS, second extension, multi-RSI with a partial last RSI, signed, restricted,
// uncompressed, padded, 32-bit, and a real ECMWF IFS slice re-encoded with DWD's flags.
it.each(reference.vectors)('decodes the libaec vector: $name', ({ options, payload, samples }) => {
  const expected = Uint32Array.from(samples.flatMap(([value, run]) => Array<number>(run!).fill(value!)));
  expect(decodeCcsdsSamples(Buffer.from(payload, 'hex'), options)).toEqual(expected);
});

it('reads full-width unsigned samples across bytes and padded intervals', () => {
  const payload = Buffer.from('fffffffffc091a2b38fc0000000000000008', 'hex');
  const options = { bitsPerSample: 32, blockSize: 2, rsi: 1, flags: 32, sampleCount: 4 };
  expect([...decodeCcsdsSamples(payload, options)]).toEqual([0xffffffff, 0x81234567, 0x80000000, 1]);
});

it('rejects exhausted fixed-width and unary payloads within a bounded subprocess', () => {
  expect(isolated(`for (const payload of [[], [0], [0xf0], ${JSON.stringify([...ccsdsPayload.subarray(0, -1)])}]) {
    assert.throws(() => decodeCcsdsSamples(Uint8Array.from(payload), ${JSON.stringify(ccsdsOptions)}), /Truncated CCSDS payload/);
  }`)).not.toThrow();
});

const nativeGrid = { ...splitSource(SPLIT_PRODUCT).upstream.nativeGrid!, pointCount: 4 };
const profile = splitSource({ ...SPLIT_PRODUCT, grid: { ...SPLIT_PRODUCT.grid, width: 2, height: 2 },
  upstream: { ...SPLIT_PRODUCT.upstream, nativeGrid } });
const SECTION_3 = 16 + 21, SECTION_4 = SECTION_3 + 35, SECTION_5 = SECTION_4 + 34;

function simpleField(bits: 0 | 8 | 16, values: readonly (number | null)[], options: { drt?: 0 | 42; codedCount?: number; decimalScale?: number; gridLength?: number } = {}): Uint8Array {
  const coded = values.filter((value): value is number => value !== null), complete = coded.length === values.length;
  const s3 = gribSection(3, options.gridLength ?? 35, [[6, 4, values.length], [12, 2, 101], [14, 1, 6], [17, 1, nativeGrid.number], [18, 1, 1]]);
  s3.bytes.set(Buffer.from(nativeGrid.uuid, 'hex').subarray(0, Math.max(0, s3.bytes.length - 19)), 19);
  const s5 = gribSection(5, options.drt === 42 ? 25 : 21, [[5, 4, options.codedCount ?? coded.length], [9, 2, options.drt ?? 0],
    [17, 2, signed16(options.decimalScale ?? 0)], [19, 1, bits], ...(options.drt === 42 ? [[21, 1, 14], [22, 1, 32], [23, 2, 128]] as GribField[] : [])]);
  s5.view.setFloat32(11, 250);
  const s6 = gribSection(6, complete ? 6 : 6 + Math.ceil(values.length / 8), [[5, 1, complete ? 255 : 0]]);
  if (!complete) values.forEach((value, index) => { if (value !== null) s6.bytes[6 + (index >> 3)] |= 0x80 >> (index & 7); });
  const s7 = gribSection(7, 5 + coded.length * bits / 8);
  coded.forEach((value, index) => {
    if (bits === 8) s7.bytes[5 + index] = value - 250;
    else if (bits === 16) s7.view.setUint16(5 + index * 2, value - 250);
  });
  return gribMessage([gribSection(1, 21, [[5, 2, 78], [12, 2, 2026], [14, 1, 1], [15, 1, 1]]), s3,
    gribSection(4, 34, [[11, 1, 2], [17, 1, 1], [22, 1, 1], [28, 1, 255]]), s5, s6, s7]);
}
/** Runs `body` in a separate Node process with a 5 s bound: a Vitest timeout cannot interrupt a synchronous decoder loop. */
function isolated(body: string) {
  const imports = [['decodeSplitGribField', './grib.ts'], ['decodeCcsdsSamples', './codec/ccsds.ts'], ['SPLIT_PRODUCT', '../../../../tests/model-fixtures.ts'],
    ['splitSource', './source.ts']].filter(([name]) => body.includes(name)).map(([name,
      path]) => `import { ${name} } from ${JSON.stringify(new URL(path!, import.meta.url).href)};`);
  const source = ["import assert from 'node:assert/strict';", ...imports, body].join('\n');
  return () => execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', source], { timeout: 5000, stdio: 'pipe' });
}
/** Runs `decode` while every Float32Array or Float64Array construction passes through `check`. */
function guardAllocations(check: (length: unknown) => void, decode: () => unknown) {
  const saved = { Float32Array: globalThis.Float32Array, Float64Array: globalThis.Float64Array };
  for (const name of ['Float32Array', 'Float64Array'] as const) {
    globalThis[name] = new Proxy(saved[name], { construct(target, args) { check(args[0]); return Reflect.construct(target, args); } }) as never;
  }
  try { return decode(); } finally { Object.assign(globalThis, saved); }
}
const noValueAllocation = () => { throw new Error('unexpected value allocation before validation'); };
/** Replaces the typed-array constructors so that any value allocation before validation throws. */
const noAllocation = (stage: string) => `for (const name of ['Float32Array', 'Float64Array']) globalThis[name] = new Proxy(globalThis[name], {
  construct() { throw new Error('unexpected value allocation before ${stage} validation'); } });`;
const nativeProfile = (message: Uint8Array) => `const profile = splitSource(SPLIT_PRODUCT);
  profile.upstream.nativeGrid = ${JSON.stringify(nativeGrid)};
  const bytes = Buffer.from(${JSON.stringify([...message])});`;

it.each([8, 16] as const)('extracts %s-bit native cells in repeated donor order with bitmap missingness', bits => {
  const bytes = simpleField(bits, [300, null, 280, 281]);
  const active = Uint32Array.of(3, 1, 0, 3, 2), target = {
    values: new Float32Array(new SharedArrayBuffer(20)), missing: new Uint8Array(new SharedArrayBuffer(5))
  };
  const decoded = decodeSplitGribField(profile, bytes, active, target);
  expect(decoded.grid).toEqual({ kind: 'unstructured', numberOfDataPoints: 4, earthShapeCode: 6,
    numberOfGridUsed: 62, numberOfGridInReference: 1, uuidOfHGrid: nativeGrid.uuid });
  expect(decoded.values).toBe(target.values); expect(decoded.missing).toBe(target.missing);
  expect([...decoded.values]).toEqual([281, NaN, 300, 281, 280]);
  expect([...decoded.missing]).toEqual([0, 1, 0, 0, 0]);
});

it('decodes equivalent 8/16-bit fields in native cell order', () => {
  const active = Uint32Array.of(0, 1, 2, 3), values = [300, 301, 280, 281];
  for (const bits of [8, 16] as const) {
    const decoded = decodeSplitGribField(profile, simpleField(bits, values), active);
    expect([...decoded.values]).toEqual(values);
    expect([...decoded.missing]).toEqual([0, 0, 0, 0]);
  }
});

it('extracts native donors from the nonconstant libaec reference block', () => {
  const count = ccsdsOptions.sampleCount;
  const base = simpleField(16, Array<number>(count).fill(250), { drt: 42 });
  const section7 = SECTION_5 + 25 + 6;
  const bytes = new Uint8Array(section7 + 5 + ccsdsPayload.length + 4), view = new DataView(bytes.buffer);
  bytes.set(base.subarray(0, section7 + 5)); bytes.set(ccsdsPayload, section7 + 5);
  bytes.set(Buffer.from('7777'), bytes.length - 4);
  view.setBigUint64(8, BigInt(bytes.length));
  view.setFloat32(SECTION_5 + 11, 0); view.setUint32(section7, 5 + ccsdsPayload.length);
  const source = { ...profile, upstream: { ...profile.upstream, nativeGrid: { ...nativeGrid, pointCount: count } } };
  const decoded = decodeSplitGribField(source, bytes, Uint32Array.of(8, 0, 3, 8));
  expect([...decoded.values]).toEqual([1011, 1000, 999, 1011]);
  expect([...decoded.missing]).toEqual([0, 0, 0, 0]);
});

it('validates native mesh identity and layout before decoding values', () => {
  const values = [300, 301, 280, 281], regular = simpleField(8, values);
  regular[SECTION_3 + 13] = 0;
  expect(() => decodeSplitGribField(profile, regular, Uint32Array.of(0))).toThrow('Expected GRIB2 grid template 3.101');
  for (const gridLength of [34, 36]) {
    expect(() => decodeSplitGribField(profile, simpleField(8, values, { gridLength }), Uint32Array.of(0)))
      .toThrow('Unsupported Split GRIB unstructured grid layout');
  }
  for (const offset of [5, 10, 11, 6, 14, 15, 17, 18, 19, 34]) {
    const bytes = simpleField(8, values);
    bytes[SECTION_3 + offset] ^= 1;
    expect(() => decodeSplitGribField(profile, bytes, Uint32Array.of(0))).toThrow(/native grid identity|unstructured grid layout/);
  }
  expect(() => decodeSplitGribField(profile, simpleField(8, values), Uint32Array.of(4))).toThrow('exceeds Split GRIB grid size');
  expect(() => decodeSplitGribField(profile, simpleField(8, values), Uint32Array.of(0), {
    values: new Float32Array(2), missing: new Uint8Array(1)
  })).toThrow('target length mismatch');
});

it('rejects oversized native point counts before allocation', () => {
  const message = simpleField(8, [300, 301, 280, 281], { drt: 42, codedCount: 0xffffffff });
  new DataView(message.buffer).setUint32(SECTION_3 + 6, 0xffffffff);
  expect(() => guardAllocations(noValueAllocation, () => decodeSplitGribField(profile, message, Uint32Array.of(0)))).toThrow(/native grid identity mismatch/);
});

it('rejects unsupported native packing before allocating or entering complex group loops', () => {
  const base = simpleField(0, [250, 250, 250, 250]);
  const section5 = new Uint8Array(49), view = new DataView(section5.buffer);
  section5.set(base.subarray(SECTION_5, SECTION_5 + 21)); view.setUint32(0, section5.length);
  section5[21] = 1; view.setUint32(31, 0xffffffff); section5[47] = 1;
  const message = new Uint8Array(base.length + section5.length - 21);
  message.set(base.subarray(0, SECTION_5)); message.set(section5, SECTION_5);
  message.set(base.subarray(SECTION_5 + 21), SECTION_5 + section5.length);
  new DataView(message.buffer).setBigUint64(8, BigInt(message.length));
  // Zero-length groups consume no payload, so an unguarded decoder loops billions of times.
  expect(isolated(`${nativeProfile(message)}
    ${noAllocation('packing')}
    for (const drt of [2, 3, 40]) {
      bytes.writeUInt16BE(drt, ${SECTION_5 + 9});
      assert.throws(() => decodeSplitGribField(profile, bytes, Uint32Array.of(0)), { message: 'Unsupported Split GRIB data representation template 5.' + drt });
    }`)).not.toThrow();
});

it('scatters ICON values and missing flags into reusable shared views', () => {
  const active = Uint32Array.of(0, 1, 2, 3), target = {
    values: new Float32Array(new SharedArrayBuffer(16)), missing: new Uint8Array(new SharedArrayBuffer(4)).fill(1)
  };
  const bytes = simpleField(8, [300, null, 280, 281]);
  const expected = decodeSplitGribField(profile, bytes, active), decoded = decodeSplitGribField(profile, bytes, active, target);
  expect(decoded.values).toBe(target.values); expect(decoded.missing).toBe(target.missing);
  expect(decoded.values).toEqual(expected.values); expect(decoded.missing).toEqual(expected.missing);
  decodeSplitGribField(profile, simpleField(8, [300, 301, 280, 281]), active, target);
  expect([...target.missing]).toEqual([0, 0, 0, 0]);
});

it.each([0, 42] as const)('decodes zero-bit template 5.%s as the unscaled reference with empty payload and bitmap masks', drt => {
  const active = Uint32Array.of(3, 0, 2, 1);
  for (const decimalScale of [-1, 0, 1]) {
    // These zero-bit fixtures were cross-checked with ecCodes 2.50.0: D is ignored.
    const value = 250;
    const complete = decodeSplitGribField(profile, simpleField(0, [250, 250, 250, 250], { drt, decimalScale }), active);
    expect([...complete.values]).toEqual([value, value, value, value]);
    expect([...complete.missing]).toEqual([0, 0, 0, 0]);
    const masked = decodeSplitGribField(profile, simpleField(0, [250, null, 250, 250], { drt, decimalScale }), active);
    expect([...masked.values]).toEqual([value, value, value, NaN]);
    expect([...masked.missing]).toEqual([0, 0, 0, 1]);
  }
  const missing = decodeSplitGribField(profile, simpleField(0, [null, null, null, null], { drt }), active);
  expect([...missing.values]).toEqual([NaN, NaN, NaN, NaN]);
  expect([...missing.missing]).toEqual([1, 1, 1, 1]);
});

it('rejects truncated 8-bit payloads with valid message framing', () => {
  const complete = simpleField(8, [300, 301, 280, 281]);
  const section7Offset = complete.length - 4 - (5 + 4);
  for (const payloadBytes of [0, 1, 3]) {
    const truncated = complete.slice(0, complete.length - (4 - payloadBytes));
    const view = new DataView(truncated.buffer);
    view.setBigUint64(8, BigInt(truncated.length));
    view.setUint32(section7Offset, 5 + payloadBytes);
    truncated.set(Buffer.from('7777'), truncated.length - 4);
    expect(() => decodeSplitGribField(profile, truncated, Uint32Array.of(0))).toThrow(/Truncated GRIB2 simple-packing payload/);
  }
});

it('applies bitmap and active-index order, preserving a valid sentinel-like value', () => {
  const decoded = decodeSplitGribField(profile, simpleField(16, [null, 9999, 280, 281]), Uint32Array.of(3, 0, 2, 1));
  expect([...decoded.values]).toEqual([281, NaN, 280, 9999]);
  expect([...decoded.missing]).toEqual([0, 1, 0, 0]);
});

it('rejects huge CCSDS counts before allocating their advertised output', () => {
  const source = splitSource(SPLIT_PRODUCT), pointCount = source.upstream.nativeGrid!.pointCount;
  const message = simpleField(8, [300, 301, 280, 281], { drt: 42, codedCount: 0xffffffff });
  new DataView(message.buffer, message.byteOffset + SECTION_3, 35).setUint32(6, pointCount);
  const bounded = (length: unknown) => { if (typeof length === 'number' && length > pointCount) throw new Error('unexpected oversized allocation'); };
  expect(() => guardAllocations(bounded, () => decodeSplitGribField(source, message, Uint32Array.of(0)))).toThrow(/coded value count exceeds grid point count/);
});

it.each([0, 42] as const)('requires coded counts to match grid or bitmap coverage for template %s', drt => {
  expect(() => decodeSplitGribField(profile, simpleField(8, [300, 301, 280, 281], { drt, codedCount: 3 }), Uint32Array.of(0))).toThrow(/grid\/bitmap coverage/);
  for (const codedCount of [2, 4]) {
    expect(() => decodeSplitGribField(profile, simpleField(8, [null, 301, 280, 281], { drt, codedCount }), Uint32Array.of(0))).toThrow(/grid\/bitmap coverage/);
  }
});

it('ignores unused bitmap padding bits when validating coverage', () => {
  const bytes = simpleField(8, [null, 301, 280, 281]);
  bytes[SECTION_5 + 21 + 6] |= 0x0f;
  const decoded = decodeSplitGribField(profile, bytes, Uint32Array.of(0, 1, 2, 3));
  expect([...decoded.values]).toEqual([NaN, 301, 280, 281]);
  expect([...decoded.missing]).toEqual([1, 0, 0, 0]);
});

it('recovers late-lead native statistical windows from one Float64 array per field', () => {
  const makeStat = (endHour: number, reference: number, delta: number): Uint8Array => {
    const base = simpleField(8, [250 + delta, 250, 250, 250]);
    const end = new Date(Date.UTC(2026, 0, 1) + endHour * 3_600_000);
    const s4 = gribSection(4, 58, [[7, 2, 8], [11, 1, 2], [17, 1, 1], [22, 1, 1], [28, 1, 255], [34, 2, end.getUTCFullYear()], [36, 1, end.getUTCMonth() + 1],
      [37, 1, end.getUTCDate()], [38, 1, end.getUTCHours()], [41, 1, 1], [47, 1, 2], [48, 1, 1], [49, 4, endHour], [53, 1, 255]]).bytes;
    const out = new Uint8Array(base.length + 24);
    out.set(base.subarray(0, SECTION_4), 0);
    out.set(s4, SECTION_4);
    out.set(base.subarray(SECTION_5), SECTION_4 + 58);
    const view = new DataView(out.buffer);
    view.setBigUint64(8, BigInt(out.length));
    view.setFloat32(SECTION_4 + 58 + 11, reference);
    return out;
  };
  const reference = 134_217_728; // 2^27: exact in Float32, while +123 loses low bits in Float32.
  const prev = decodeSplitGribField(profile, makeStat(71, reference, 0), Uint32Array.of(0));
  const curr = decodeSplitGribField(profile, makeStat(72, reference, 123), Uint32Array.of(0));
  expect(curr.values).toBeInstanceOf(Float64Array);
  expect(curr.values[0]! - prev.values[0]!).toBe(123);
  const recovered = recoverSplitGribFlux(profile, 'sensibleHeatFlux', curr, prev, 72);
  expect(recovered.values).toBeInstanceOf(Float32Array);
  expect(recovered.values[0]).toBe(Math.fround((reference + 72 * 123) * profile.upstream.fields.sensibleHeatFlux.scale));
});
