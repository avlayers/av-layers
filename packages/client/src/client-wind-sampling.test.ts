import { expect, it } from 'vitest';
import { FINE_CELL, LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE, WIND_FINE_CELL_BYTES, encodeLift } from '@av/contracts/wind-data';
import { STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_VALID, SUPPORT_CUMULUS } from '@av/contracts/layers';
import { validFineCell, validateChunk } from './client-wind-sampling.ts';

const liftTile = () => {
  const bytes = new Uint8Array(LIFT_OVERVIEW_TILE_SIZE ** 2 * LIFT_OVERVIEW_CELL_BYTES), view = new DataView(bytes.buffer);
  for (let pos = 0; pos < bytes.length; pos += LIFT_OVERVIEW_CELL_BYTES) {
    view.setUint16(pos, encodeLift(1800), true); view.setUint16(pos + 2, encodeLift(900), true);
    view.setUint8(pos + 4, STATUS_VALID | SUPPORT_CUMULUS); view.setUint8(pos + 5, STATUS_NO_LIFT);
  }
  return bytes;
};

it('accepts lift pyramid tiles with valid flag bytes and rejects bad sizes and flags', () => {
  expect(validateChunk('lift-4', liftTile(), 16, 2, false)).toBeInstanceOf(DataView);
  expect(() => validateChunk('lift-4', liftTile().subarray(6), 16, 2, false)).toThrow('Invalid lift chunk size');
  for (const [offset, flags] of [[4, STATUS_OUTSIDE | SUPPORT_CUMULUS], [5, STATUS_OUTSIDE | 0x04], [6 * 1023 + 5, 0x80 | 0x40 | 0x03]] as const) {
    const bytes = liftTile(); bytes[offset] = flags;
    expect(() => validateChunk('lift-4', bytes, 16, 2, false)).toThrow('Invalid lift chunk');
  }
});

it('validates v4 fine cells by their packed status, reserved byte and both lift flag bytes', () => {
  const bytes = new Uint8Array(WIND_FINE_CELL_BYTES), view = new DataView(bytes.buffer);
  view.setUint8(FINE_CELL.packed, STATUS_VALID | 16); view.setUint8(FINE_CELL.mslFlags, STATUS_VALID); view.setUint8(FINE_CELL.aglFlags, STATUS_NO_LIFT);
  expect(validFineCell(view, 0)).toBe(true);
  for (const [offset, value] of [[FINE_CELL.packed, STATUS_NO_LIFT | 16], [FINE_CELL.packed, 0x20], [9, 1], [FINE_CELL.mslFlags, STATUS_OUTSIDE | SUPPORT_CUMULUS], [FINE_CELL.aglFlags, 0x80 | 0x40 | 0x03]] as const) {
    const copy = Uint8Array.from(bytes); copy[offset] = value;
    expect(validFineCell(new DataView(copy.buffer), 0)).toBe(false);
  }
});
