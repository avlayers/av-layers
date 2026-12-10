import * as z from './zod.ts';
import { encodeBoundedJson, parseBoundedJson, ResourceLimitError } from './json.js';
import { PAGED_SPARSE_ROOT_LIMIT, SAMPLE_BLOCK_SIZE } from './format.js';
export { PAGED_SPARSE_ROOT_LIMIT } from './format.js';
import { sha256Hex } from './reader-digest.js';
import type { SparseCoverage } from './sparse-coverage.js';

/** Stored blocks in one paged directory page. 512 × 72 B is about 37 KiB. */
export const PAGED_SPARSE_PAGE_BLOCKS = 512;
export const PAGED_SPARSE_BLOCK_BYTES = 72;
const PAGED_ROOT_TOKENS = 262_144;
const PAGED_ROOT_ENTRIES = 16_384;
const MASK_BYTES = 32;

const digest = z.string().check(z.regex(/^[a-f0-9]{64}$/));
const pageSchema = z.strictObject({
  firstBlock: z.number().check(z.int(), z.nonnegative()),
  blockCount: z.number().check(z.int(), z.positive(), z.lte(PAGED_SPARSE_PAGE_BLOCKS)),
  firstSlot: z.number().check(z.int(), z.nonnegative()),
  lastSlot: z.number().check(z.int(), z.nonnegative()),
  sha256: digest,
  bytes: z.number().check(z.int(), z.positive(), z.lte(PAGED_SPARSE_PAGE_BLOCKS * PAGED_SPARSE_BLOCK_BYTES))
});
const pagedSparseRootSchema = z.strictObject({
  version: z.literal(1),
  coverageHash: digest,
  gridHash: digest,
  sparseSha256: digest,
  blockCount: z.number().check(z.int(), z.positive()),
  totalStoredCells: z.number().check(z.int(), z.nonnegative()),
  pages: z.array(pageSchema).check(z.minLength(1), z.maxLength(8192))
});
export type PagedSparseRoot = z.infer<typeof pagedSparseRootSchema>;

interface PagedSparseGrid { readonly width: number; readonly height: number; readonly wrapLongitude: boolean }
interface PagedSparseBlock {
  readonly ordinal: number;
  readonly blockId: number;
  readonly prefixStoredCells: number;
  readonly output: Uint8Array;
  readonly halo: Uint8Array;
}

/** Packed sample-block extent: the 16×16 core plus the stored halo row and column. */
export function pagedBlockExtent(grid: PagedSparseGrid, blockId: number): { row: number; column: number; width: number; height: number } {
  const columns = Math.ceil(grid.width / SAMPLE_BLOCK_SIZE);
  const row = Math.floor(blockId / columns) * SAMPLE_BLOCK_SIZE;
  const column = (blockId % columns) * SAMPLE_BLOCK_SIZE;
  const coreWidth = Math.min(SAMPLE_BLOCK_SIZE, grid.width - column);
  return {
    row, column,
    width: grid.wrapLongitude ? coreWidth + 1 : Math.min(coreWidth + 1, grid.width - column),
    height: Math.min(SAMPLE_BLOCK_SIZE + 1, grid.height - row)
  };
}

function assertPagedSparseRoot(root: PagedSparseRoot): void {
  let next = 0, previousSlot = -1;
  for (const page of root.pages) {
    if (page.firstBlock !== next || page.bytes !== page.blockCount * PAGED_SPARSE_BLOCK_BYTES || page.firstSlot > page.lastSlot || page.firstSlot <= previousSlot) {
      throw new Error('Paged sparse page range mismatch');
    }
    previousSlot = page.lastSlot;
    next += page.blockCount;
  }
  if (next !== root.blockCount) throw new Error('Paged sparse page range mismatch');
}

export function parsePagedSparseRoot(bytes: Uint8Array): PagedSparseRoot {
  if (bytes.byteLength > PAGED_SPARSE_ROOT_LIMIT) throw new ResourceLimitError('Paged sparse root exceeds byte budget');
  const root = pagedSparseRootSchema.parse(parseBoundedJson(bytes, PAGED_ROOT_TOKENS, PAGED_ROOT_ENTRIES));
  assertPagedSparseRoot(root);
  return root;
}

/** Page index whose slot span contains `slot`, or −1 when that block is not stored. */
export function pagedSparsePageIndex(root: PagedSparseRoot, slot: number): number {
  let lo = 0, hi = root.pages.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (root.pages[mid]!.lastSlot < slot) lo = mid + 1;
    else hi = mid;
  }
  const page = root.pages[lo];
  return page && slot >= page.firstSlot && slot <= page.lastSlot ? lo : -1;
}

export function decodePagedSparsePage(bytes: Uint8Array, blockCount = bytes.length / PAGED_SPARSE_BLOCK_BYTES): void {
  if (!Number.isInteger(blockCount) || blockCount < 1 || blockCount > PAGED_SPARSE_PAGE_BLOCKS || bytes.length !== blockCount * PAGED_SPARSE_BLOCK_BYTES) {
    throw new Error('Invalid paged sparse page');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let previousId = -1, previousPrefix = -1;
  for (let i = 0; i < blockCount; i++) {
    const blockId = view.getUint32(i * PAGED_SPARSE_BLOCK_BYTES, true);
    const prefix = view.getUint32(i * PAGED_SPARSE_BLOCK_BYTES + 4, true);
    if (blockId <= previousId || (i > 0 && prefix <= previousPrefix)) throw new Error('Invalid paged sparse page');
    previousId = blockId;
    previousPrefix = prefix;
  }
}

export function lookupPagedSparseBlock(bytes: Uint8Array, slot: number): PagedSparseBlock | null {
  const count = bytes.length / PAGED_SPARSE_BLOCK_BYTES;
  if (!Number.isInteger(count) || count < 1) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let lo = 0, hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const id = view.getUint32(mid * PAGED_SPARSE_BLOCK_BYTES, true);
    if (id < slot) lo = mid + 1;
    else hi = mid;
  }
  if (lo >= count || view.getUint32(lo * PAGED_SPARSE_BLOCK_BYTES, true) !== slot) return null;
  const origin = lo * PAGED_SPARSE_BLOCK_BYTES;
  return {
    ordinal: lo, blockId: slot, prefixStoredCells: view.getUint32(origin + 4, true),
    output: bytes.subarray(origin + 8, origin + 8 + MASK_BYTES),
    halo: bytes.subarray(origin + 8 + MASK_BYTES, origin + PAGED_SPARSE_BLOCK_BYTES)
  };
}

/** Output and halo bits for one cell, matching `sparseCoverageLookup` on the same directory. @internal */
export function lookupPagedSparseCell(bytes: Uint8Array, grid: PagedSparseGrid, x: number, y: number): { output: boolean; halo: boolean; block: PagedSparseBlock } | null {
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || y < 0 || y >= grid.height) return null;
  if (grid.wrapLongitude) x = ((x % grid.width) + grid.width) % grid.width;
  else if (x < 0 || x >= grid.width) return null;
  const columns = Math.ceil(grid.width / SAMPLE_BLOCK_SIZE);
  const slot = Math.floor(y / SAMPLE_BLOCK_SIZE) * columns + Math.floor(x / SAMPLE_BLOCK_SIZE);
  const block = lookupPagedSparseBlock(bytes, slot);
  if (!block) return null;
  const local = (y % SAMPLE_BLOCK_SIZE) * SAMPLE_BLOCK_SIZE + (x % SAMPLE_BLOCK_SIZE);
  const bit = 1 << (local & 7), offset = local >> 3;
  const output = (block.output[offset]! & bit) !== 0, halo = (block.halo[offset]! & bit) !== 0;
  return output || halo ? { output, halo, block } : null;
}

export async function encodePagedSparseCoverage(coverage: SparseCoverage, grid: PagedSparseGrid, coverageHash: string, sparseSha256: string): Promise<{ root: PagedSparseRoot; rootBytes: Uint8Array; pages: Uint8Array[] }> {
  if (grid.width !== coverage.width || grid.height !== coverage.height || grid.wrapLongitude !== coverage.wrapLongitude) throw new Error('Paged sparse grid mismatch');
  if (!/^[a-f0-9]{64}$/.test(coverageHash) || !/^[a-f0-9]{64}$/.test(sparseSha256) || coverage.gridHash.length !== 64) throw new Error('Paged sparse identity mismatch');
  const count = coverage.blockIds.length;
  if (!count) throw new Error('Paged sparse coverage is empty');
  const pages: Uint8Array[] = [];
  const described: PagedSparseRoot['pages'] = [];
  let prefix = 0;
  for (let start = 0; start < count; start += PAGED_SPARSE_PAGE_BLOCKS) {
    const blockCount = Math.min(PAGED_SPARSE_PAGE_BLOCKS, count - start);
    const bytes = new Uint8Array(blockCount * PAGED_SPARSE_BLOCK_BYTES);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < blockCount; i++) {
      const block = start + i, blockId = coverage.blockIds[block]!;
      const extent = pagedBlockExtent(grid, blockId), cells = extent.width * extent.height;
      const origin = i * PAGED_SPARSE_BLOCK_BYTES;
      view.setUint32(origin, blockId, true);
      view.setUint32(origin + 4, prefix, true);
      bytes.set(coverage.output.subarray(block * MASK_BYTES, (block + 1) * MASK_BYTES), origin + 8);
      bytes.set(coverage.halo.subarray(block * MASK_BYTES, (block + 1) * MASK_BYTES), origin + 8 + MASK_BYTES);
      prefix += cells;
      if (prefix > 0xffffffff) throw new Error('Paged sparse cell count exceeds uint32');
    }
    decodePagedSparsePage(bytes, blockCount);
    const first = view.getUint32(0, true), last = view.getUint32((blockCount - 1) * PAGED_SPARSE_BLOCK_BYTES, true);
    described.push({ firstBlock: start, blockCount, firstSlot: first, lastSlot: last, sha256: await sha256Hex(bytes), bytes: bytes.length });
    pages.push(bytes);
  }
  const root = pagedSparseRootSchema.parse({
    version: 1, coverageHash, gridHash: coverage.gridHash, sparseSha256, blockCount: count, totalStoredCells: prefix, pages: described
  });
  assertPagedSparseRoot(root);
  return { root, rootBytes: encodeBoundedJson(root, PAGED_SPARSE_ROOT_LIMIT, PAGED_ROOT_TOKENS, PAGED_ROOT_ENTRIES), pages };
}
