/** GRIB2 section 5 and PDT 4.8 fields shared by the split and indexed adapters; each adapter applies its own policy. */

const signed16 = (view: DataView, offset: number) => {
  const raw = view.getUint16(offset);
  return raw & 0x8000 ? -(raw & 0x7fff) : raw;
};

/** Reads the common section 5 octets; callers check `section5.length >= 21` first. */
export function readPackingHeader(section5: Uint8Array) {
  const view = new DataView(section5.buffer, section5.byteOffset, section5.byteLength);
  const binaryScaleFactor = signed16(view, 15), decimalScaleFactor = signed16(view, 17);
  return {
    codedValueCount: view.getUint32(5),
    template: view.getUint16(9),
    referenceValue: view.getFloat32(11),
    binaryScaleFactor,
    decimalScaleFactor,
    bitsPerValue: view.getUint8(19),
    binaryScale: 2 ** binaryScaleFactor,
    decimalScale: 10 ** -decimalScaleFactor
  };
}

/**
 * Reads the single time range of a PDT 4.8 section 4, or of 4.11 with `offset` 3 for its ensemble octets; callers check
 * its layout first. `endMs` is NaN for an invalid date.
 */
export function readStatisticalWindow(section4: Uint8Array, offset: 0 | 3 = 0) {
  const view = new DataView(section4.buffer, section4.byteOffset + offset, section4.byteLength - offset);
  section4 = section4.subarray(offset);
  const parts = [view.getUint16(34), section4[36]!, section4[37]!, section4[38]!, section4[39]!, section4[40]!] as const;
  const endMs = Date.UTC(parts[0], parts[1] - 1, parts[2], parts[3], parts[4], parts[5]), end = new Date(endMs);
  const valid = end.getUTCFullYear() === parts[0] && end.getUTCMonth() + 1 === parts[1] && end.getUTCDate() === parts[2] &&
    end.getUTCHours() === parts[3] && end.getUTCMinutes() === parts[4] && end.getUTCSeconds() === parts[5];
  return {
    endMs: valid ? endMs : NaN,
    missingCount: view.getUint32(42),
    process: section4[46]!,
    incrementType: section4[47]!,
    rangeUnit: section4[48]!,
    rangeLength: view.getUint32(49),
    incrementUnit: section4[53]!,
    increment: view.getUint32(54)
  };
}
