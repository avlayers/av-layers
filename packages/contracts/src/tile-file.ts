import { parseBoundedJson } from './json.ts';

const PREFIX_BYTES = 12, JSON_LIMIT = 16 * 1024, JSON_TOKENS = 2048;
export const ROW_BYTES = 44;

interface Format {
  readonly name: 'Launch' | 'XC';
  readonly magic: number;
  readonly headBytes: number;
  readonly tileBytes: number;
  readonly rawBytes: number;
}
export interface TileRange { readonly offset: number; readonly bytes: number; readonly sha256: string }

/** ALW1 and AXC1 share the directory. The format supplies its address bytes in wire order. */
export function encodeTileFile<T extends { readonly bytes: Uint8Array; readonly sha256: string }>(
  format: Format, header: object, tiles: readonly T[], address: (tile: T) => [number, number] | [number, number, number]
): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const head = PREFIX_BYTES + json.length + tiles.length * ROW_BYTES;
  if (json.length > JSON_LIMIT || head > format.headBytes) throw new RangeError(`${format.name} file index exceeds its budget`);
  const out = new Uint8Array(tiles.reduce((sum, tile) => sum + tile.bytes.length, head)), view = new DataView(out.buffer);
  view.setUint32(0, format.magic, true); view.setUint32(4, json.length, true); view.setUint32(8, tiles.length, true);
  out.set(json, PREFIX_BYTES);
  let row = PREFIX_BYTES + json.length, offset = head;
  for (const tile of tiles) {
    const { bytes, sha256 } = tile, coords = address(tile);
    if (!bytes.length || bytes.length > format.tileBytes) throw new RangeError(`${format.name} tile ${coords.join('/')} exceeds its budget: ${bytes.length} B`);
    out.set(coords, row);
    view.setUint32(row + 4, offset, true); view.setUint32(row + 8, bytes.length, true);
    for (let i = 0; i < 32; i++) out[row + 12 + i] = parseInt(sha256.slice(i * 2, i * 2 + 2), 16);
    out.set(bytes, offset);
    row += ROW_BYTES; offset += bytes.length;
  }
  return out;
}

/** Keep only packed rows. A lookup expands one digest after validating the whole directory. */
export function parseTileFile<H>(format: Format, head: Uint8Array, parseHeader: (value: unknown) => H) {
  const prefix = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const name = format.name === 'XC' ? 'XC' : 'launch';
  if (head.length < PREFIX_BYTES || prefix.getUint32(0, true) !== format.magic) {
    throw new RangeError(name === 'XC' ? 'Not an XC file' : 'Not a launch file');
  }
  const json = prefix.getUint32(4, true), count = prefix.getUint32(8, true), start = PREFIX_BYTES + json, end = start + count * ROW_BYTES;
  if (json > JSON_LIMIT || end > head.length) throw new RangeError(`${format.name} file index is cut short`);
  const header = parseHeader(parseBoundedJson(head.subarray(PREFIX_BYTES, start), JSON_TOKENS));
  const rows = new Uint8Array(head.subarray(start, end)), view = new DataView(rows.buffer);
  for (let row = 0, offset = end; row < rows.length; row += ROW_BYTES) {
    const bytes = view.getUint32(row + 8, true);
    if (view.getUint32(row + 4, true) !== offset || !bytes || bytes > format.tileBytes) throw new RangeError(`Invalid ${name} file index`);
    offset += bytes;
  }
  return { header, rows, view };
}

/** Read the digest in wire order, eight bytes per hex conversion. */
export function tileRange(view: DataView, row: number): TileRange {
  let sha256 = '';
  for (let i = row + 12; i < row + ROW_BYTES; i += 8) sha256 += view.getBigUint64(i).toString(16).padStart(16, '0');
  return { offset: view.getUint32(row + 4, true), bytes: view.getUint32(row + 8, true), sha256 };
}

/** Both tile bodies start with a length-prefixed JSON header, followed by format-specific arrays. */
export async function inflateTile(format: Format, stored: Uint8Array) {
  const reader = new Blob([stored as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks: (Uint8Array | undefined)[] = [];
  let total = 0;
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    total += next.value.length;
    if (total > format.rawBytes) { await reader.cancel(); throw new RangeError(format.name === 'XC' ? 'XC tile too large' : 'Launch tile exceeds its budget'); }
    chunks.push(next.value);
  }
  const raw = new Uint8Array(total);
  let at = 0;
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]!;
    raw.set(chunk, at);
    at += chunk.length;
    chunks[i] = undefined;
  }
  chunks.length = 0;
  const json = raw.length < 4 ? Infinity : new DataView(raw.buffer).getUint32(0, true);
  if (json > JSON_LIMIT || 4 + json > raw.length) throw new RangeError(format.name === 'XC' ? 'Short XC tile' : 'Launch tile is cut short');
  return { header: parseBoundedJson(raw.subarray(4, 4 + json), JSON_TOKENS), body: raw.subarray(4 + json) };
}
