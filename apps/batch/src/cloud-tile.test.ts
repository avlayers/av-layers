import { describe, expect, it } from 'vitest';
import { STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { sparseCoverageFromDense, sparseCoverageLookup } from '@av/contracts/sparse-coverage';
import { CLOUD_CUMULUS, CLOUD_HILLS, CLOUD_LAND, CLOUD_MAYBE, CLOUD_SPREADS, CLOUD_TIER_SHIFT, FIELD_CELL_BYTES, FIELD_ENCODINGS, STABLE_NONE, STABLE_SHIFT, STABLE_SLIGHT, STABLE_STRONG } from '@av/contracts/wind-data';
import type { WholeDomainGrid } from '@av/contracts';
import { encodeCloudTile } from './wind-data.js';

const SIZE = 128, encoding = FIELD_ENCODINGS['surface-lcl-msl']!, tier = (t: number) => t << CLOUD_TIER_SHIFT;

/** A 128 × 128 native grid, every cell covered, base 3,000 m, blue on land; `edit` sets cells by native x, y. */
function grid(edit: (set: (x: number, y: number, value: number, bits: number, flags?: number) => void) => void, inside = (_x: number, _y: number) => true) {
  const output = new Uint8Array(SIZE * SIZE / 8);
  for (let i = 0; i < SIZE * SIZE; i++) if (inside(i % SIZE, Math.floor(i / SIZE))) output[i >> 3]! |= 1 << (i & 7);
  const coverage = sparseCoverageFromDense({ width: SIZE, height: SIZE, wrapLongitude: false, gridHash: 'c'.repeat(64), output, halo: new Uint8Array(output.length) });
  const stored = coverage.offsets[coverage.offsets.length - 1]!;
  const field = { values: new Float32Array(stored).fill(3000), flags: new Uint8Array(stored).fill(STATUS_VALID), cloud: new Uint8Array(stored).fill(CLOUD_LAND), coverage };
  edit((x, y, value, bits, flags = STATUS_VALID) => {
    const offset = sparseCoverageLookup(coverage, x, y)!.offset;
    field.values[offset] = value; field.cloud[offset] = bits; field.flags[offset] = flags;
  });
  const native = { width: SIZE, height: SIZE } as WholeDomainGrid['native'];
  /** Stored value and flags of tile 0's cell (cx, cy) at `stride`. */
  return (stride: number, cx = 0, cy = 0) => {
    const bytes = encodeCloudTile(native, coverage, field, encoding, stride, 0, 0), view = new DataView(bytes.buffer), pos = (cy * 64 + cx) * FIELD_CELL_BYTES;
    return { stored: view.getUint16(pos, true), flags: view.getUint8(pos + 2) };
  };
}

describe('encodeCloudTile', () => {
  it('keeps each native cell, with its base and bits', () => {
    const at = grid(set => set(1, 0, 1200, tier(CLOUD_SPREADS) | CLOUD_HILLS | CLOUD_LAND));
    expect(at(1, 1, 0)).toEqual({ stored: 2200, flags: STATUS_VALID | tier(CLOUD_SPREADS) | CLOUD_HILLS | CLOUD_LAND });
    expect(at(1, 0, 0)).toEqual({ stored: 4000, flags: STATUS_VALID | CLOUD_LAND });
  });

  it.each([[3, 0], [4, CLOUD_CUMULUS], [5, CLOUD_CUMULUS]])('draws cumulus from half the cells: %s in 8 gives tier %s in every coarse cell', (k, expected) => {
    // Cell (x, y) is cumulus when (x + 3y) mod 8 < k, so every 8 × 8 block holds exactly k / 8.
    const at = grid(set => {
      for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) if ((x + y * 3) % 8 < k) set(x, y, 1500, tier(CLOUD_CUMULUS) | CLOUD_LAND);
    });
    for (const stride of [8, 16, 32]) for (let c = 0; c < SIZE / stride; c++) expect((at(stride, c, c).flags >> CLOUD_TIER_SHIFT) & 3).toBe(expected);
  });

  it('gives maybe when cumulus and maybe reach half, with the base of the maybe and cumulus cells', () => {
    const at = grid(set => { set(0, 0, 1000, tier(CLOUD_CUMULUS) | CLOUD_LAND); set(1, 0, 1400, tier(CLOUD_MAYBE) | CLOUD_LAND); });
    expect(at(2)).toEqual({ stored: 2200, flags: STATUS_VALID | tier(CLOUD_MAYBE) | CLOUD_LAND });
  });

  it('keeps tier mean for coarse Cloud base overlays while preserving CLOUD_HILLS and out-of-range unavailability within FLOOR_CELLS (#1589)', () => {
    const at = grid(set => {
      // 2×2 cell (0, 0): three cumulus cells at 2400–2800 m plus one blue cell at 1200 m -> cumulus mean 2600 m.
      set(0, 0, 2400, tier(CLOUD_CUMULUS) | CLOUD_LAND);
      set(1, 0, 2600, tier(CLOUD_CUMULUS) | CLOUD_LAND);
      set(0, 1, 2800, tier(CLOUD_CUMULUS) | CLOUD_LAND);
      set(1, 1, 1200, CLOUD_LAND);
      // 4×4 cell (1, 0) [x=4..7, y=0..3]: 15 cumulus cells at 2400 m plus 1 CLOUD_HILLS cell at 800 m -> keeps CLOUD_HILLS and tier mean (15*2400/15 = 2400 m).
      for (let y = 0; y < 4; y++) for (let x = 4; x < 8; x++) set(x, y, 2400, tier(CLOUD_CUMULUS) | CLOUD_LAND);
      set(5, 1, 800, CLOUD_HILLS | CLOUD_LAND);
      // 2×2 cell (4, 0) [x=8..9, y=0..1]: 1 out-of-range finite value (70000 m > uint16) marks stride-2 cell unavailable.
      set(8, 0, 70_000, CLOUD_LAND);
    });
    expect(at(2, 0, 0)).toEqual({ stored: 3600, flags: STATUS_VALID | tier(CLOUD_CUMULUS) | CLOUD_LAND });
    expect(at(2, 2, 0)).toEqual({ stored: 3400, flags: STATUS_VALID | tier(CLOUD_CUMULUS) | CLOUD_HILLS | CLOUD_LAND });
    expect(at(4, 1, 0)).toEqual({ stored: 3400, flags: STATUS_VALID | tier(CLOUD_CUMULUS) | CLOUD_HILLS | CLOUD_LAND });
    expect(at(2, 4, 0)).toEqual({ stored: 0, flags: STATUS_UNAVAILABLE });
  });

  it('keeps a lone hilltop up to 64 native cells, then needs a quarter, and keeps its land in the sea', () => {
    const sea = grid(set => {
      for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) set(x, y, 3000, 0);
      set(5, 5, 900, CLOUD_HILLS | CLOUD_LAND);
    });
    expect([sea(4, 1, 1).flags, sea(8).flags]).toEqual([STATUS_VALID | CLOUD_HILLS | CLOUD_LAND, STATUS_VALID | CLOUD_HILLS | CLOUD_LAND]);
    expect([16, 32].map(stride => sea(stride).flags)).toEqual([STATUS_VALID, STATUS_VALID]);
    // A quarter of a 32 × 32 cell (an 8-row strip) keeps the mark at stride 32; land, a quarter here, comes with it.
    const strip = grid(set => {
      for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) set(x, y, 3000, y < 8 ? CLOUD_HILLS | CLOUD_LAND : 0);
    });
    expect(strip(32).flags).toBe(STATUS_VALID | CLOUD_HILLS | CLOUD_LAND);
  });

  it('keeps the strongest stable-air class half the cells of known stability reach', () => {
    const stable = (k: number) => k << STABLE_SHIFT;
    // A 2 × 2 cell: strong, slight, none, unknown. Two of three known reach slight; one of three reaches strong.
    const at = grid(set => { set(0, 0, 3000, CLOUD_LAND | stable(STABLE_STRONG)); set(1, 0, 3000, CLOUD_LAND | stable(STABLE_SLIGHT)); set(0, 1, 3000, CLOUD_LAND | stable(STABLE_NONE)); });
    expect([at(1, 0, 0).flags, at(2).flags]).toEqual([STATUS_VALID | CLOUD_LAND | stable(STABLE_STRONG), STATUS_VALID | CLOUD_LAND | stable(STABLE_SLIGHT)]);
    expect(at(1, 1, 1).flags).toBe(STATUS_VALID | CLOUD_LAND);
  });

  it('counts land from half the valid cells', () => {
    const at = grid(set => { for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if (x < 4) set(x, y, 3000, 0); });
    expect(at(8).flags).toBe(STATUS_VALID | CLOUD_LAND);
    const less = grid(set => { for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if (x < 5) set(x, y, 3000, 0); });
    expect(less(8).flags).toBe(STATUS_VALID);
  });

  it('propagates a single unavailable child up to FLOOR_CELLS (stride <= 8), falls back to majority at stride 16, and keeps outside borders (#1589)', () => {
    const at = grid(set => { set(0, 0, NaN, 0, STATUS_UNAVAILABLE); });
    expect([at(2).flags, at(4).flags, at(8).flags]).toEqual([STATUS_UNAVAILABLE, STATUS_UNAVAILABLE, STATUS_UNAVAILABLE]);
    // At continental stride 16 (256 > FLOOR_CELLS = 64), 1 unavailable child does not blank 255 valid cells.
    expect(at(16).flags).toBe(STATUS_VALID | CLOUD_LAND);
    const mostlyMissing = grid(set => {
      for (let y = 0; y < 16; y++) for (let x = 0; x < 9; x++) set(x, y, NaN, 0, STATUS_UNAVAILABLE);
    });
    expect(mostlyMissing(16).flags).toBe(STATUS_UNAVAILABLE);
    // Domain borders: 1 unavailable + 3 outside -> STATUS_OUTSIDE; 2 unavailable + 2 outside -> STATUS_UNAVAILABLE.
    const oneCovered = grid(set => set(0, 0, NaN, 0, STATUS_UNAVAILABLE), (x, y) => x === 0 && y === 0);
    expect(oneCovered(2).flags).toBe(STATUS_OUTSIDE);
    const halfCovered = grid(set => { set(0, 0, NaN, 0, STATUS_UNAVAILABLE); set(1, 0, NaN, 0, STATUS_UNAVAILABLE); }, (x, y) => y === 0 && x < 2);
    expect(halfCovered(2).flags).toBe(STATUS_UNAVAILABLE);
    const edge = grid(() => {}, x => x !== 0 && x !== 1);
    expect([edge(2).flags, edge(4).flags]).toEqual([STATUS_OUTSIDE, STATUS_VALID | CLOUD_LAND]);
  });

  it('refuses a field without its cloud bits', () => {
    const output = new Uint8Array(SIZE * SIZE / 8).fill(255);
    const coverage = sparseCoverageFromDense({ width: SIZE, height: SIZE, wrapLongitude: false, gridHash: 'c'.repeat(64), output, halo: new Uint8Array(output.length) });
    const stored = coverage.offsets[coverage.offsets.length - 1]!;
    expect(() => encodeCloudTile({ width: SIZE, height: SIZE } as WholeDomainGrid['native'], coverage, { values: new Float32Array(stored), flags: new Uint8Array(stored), coverage }, encoding, 1, 0, 0))
      .toThrow('needs its cloud bits');
  });
});
