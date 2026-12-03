// Byte-level GRIB2 builders for the batch source tests. Every call returns a fresh array.
export type GribField = readonly [offset: number, size: 1 | 2 | 4, value: number];

/** A section of `length` bytes with its length and number set, then each `[offset, size, value]` written big-endian. */
export function gribSection(number: number, length: number, fields: readonly GribField[] = []) {
  const bytes = new Uint8Array(length), view = new DataView(bytes.buffer);
  view.setUint32(0, length); bytes[4] = number;
  for (const [offset, size, value] of fields) {
    if (size === 1) view.setUint8(offset, value); else if (size === 2) view.setUint16(offset, value); else view.setUint32(offset, value);
  }
  return { bytes, view };
}

/** UTC year, month, day, hour, minute and second of `date` from `offset`. */
export const gribTime = (offset: number, date: Date): GribField[] => [[offset, 2, date.getUTCFullYear()], [offset + 2, 1, date.getUTCMonth() + 1],
  [offset + 3, 1, date.getUTCDate()], [offset + 4, 1, date.getUTCHours()], [offset + 5, 1, date.getUTCMinutes()], [offset + 6, 1, date.getUTCSeconds()]];

/** A fixed surface: type, scale factor and scaled value; a null value is written as the all-ones missing value. */
export const gribSurface = (offset: number, type: number, value: number | null | undefined): GribField[] =>
  [[offset, 1, type], [offset + 1, 1, value == null ? 0xff : 0], [offset + 2, 4, value == null ? 0xffffffff : value]];

/** GRIB2 sign-and-magnitude encoding of a 16-bit scale factor. */
export const signed16 = (value: number) => value < 0 ? 0x8000 | -value : value;

/** Indicator section, the given sections in order, and the end marker, with the total length filled in. */
export function gribMessage(sections: readonly { bytes: Uint8Array }[], discipline = 0): Uint8Array {
  const length = 20 + sections.reduce((sum, section) => sum + section.bytes.length, 0), message = new Uint8Array(length);
  message.set([0x47, 0x52, 0x49, 0x42]); message[6] = discipline; message[7] = 2;
  new DataView(message.buffer).setBigUint64(8, BigInt(length));
  let offset = 16;
  for (const section of sections) { message.set(section.bytes, offset); offset += section.bytes.length; }
  message.set([0x37, 0x37, 0x37, 0x37], offset);
  return message;
}
