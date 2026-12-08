import { describe, expect, it } from 'vitest';
import { decodeSparseCoverage, encodeSparseCoverage, sparseCoverageFromDense, sparseCoverageLookup } from './sparse-coverage.js';
import { decodePagedSparsePage, encodePagedSparseCoverage, lookupPagedSparseBlock, lookupPagedSparseCell, pagedBlockExtent, pagedSparsePageIndex, parsePagedSparseRoot, PAGED_SPARSE_PAGE_BLOCKS } from './sparse-coverage-paged.js';
import { denseCoverage } from '../../../tests/science-fixtures.js';
import { prepareShardedSamplePackLayout } from '@av/forecast';

const gridHash = 'ab'.repeat(32);
const dense = (...args: Parameters<typeof denseCoverage>) => ({ ...denseCoverage(...args), gridHash });

describe('paged sparse coverage', () => {
  it('matches sparse lookup, pack cell prefixes, and page seams', async () => {
    const source = dense(40, 20, true, [[0, 0], [15, 15], [16, 0], [39, 19], [31, 8]]);
    const coverage = sparseCoverageFromDense(source);
    const sparseSha = 'cd'.repeat(32);
    const encoded = await encodePagedSparseCoverage(coverage, coverage, 'ef'.repeat(32), sparseSha);
    const root = parsePagedSparseRoot(encoded.rootBytes);
    expect(root).toEqual(encoded.root);
    expect(root.sparseSha256).toBe(sparseSha);
    expect(root.blockCount).toBe(coverage.blockIds.length);
    const layout = prepareShardedSamplePackLayout(source, coverage.blockIds, 3);
    expect(root.totalStoredCells).toBe(layout.storedCells);
    let prefix = 0;
    for (const [ordinal, blockId] of coverage.blockIds.entries()) {
      const page = pagedSparsePageIndex(root, blockId);
      const block = lookupPagedSparseBlock(encoded.pages[page]!, blockId);
      const extent = pagedBlockExtent(coverage, blockId);
      expect(block).toMatchObject({ ordinal: ordinal % PAGED_SPARSE_PAGE_BLOCKS, blockId, prefixStoredCells: prefix });
      expect(layout.block(ordinal).byteOffset).toBe(prefix * 3 * 5);
      prefix += extent.width * extent.height;
      for (let y = extent.row; y < Math.min(extent.row + 16, coverage.height); y++) {
        for (let x = extent.column; x < Math.min(extent.column + 16, coverage.width); x++) {
          expect(lookupPagedSparseCell(encoded.pages[page]!, coverage, x, y)?.output ?? false).toBe(sparseCoverageLookup(coverage, x, y)?.output ?? false);
        }
      }
    }
    expect(prefix).toBe(root.totalStoredCells);
    expect(lookupPagedSparseCell(encoded.pages[0]!, coverage, -1, 0)?.output).toBe(sparseCoverageLookup(coverage, 39, 0)?.output);
    expect(decodeSparseCoverage(encodeSparseCoverage(coverage)).blockIds).toEqual(coverage.blockIds);
  });

  it('splits 513 stored blocks across a page boundary', async () => {
    const width = 16 * 33, height = 16, cells = width * height, bytes = Math.ceil(cells / 8);
    const output = new Uint8Array(bytes).fill(0xff), halo = new Uint8Array(bytes);
    const coverage = sparseCoverageFromDense({ width, height, wrapLongitude: false, gridHash, output, halo });
    expect(coverage.blockIds.length).toBe(33);
    const wide = sparseCoverageFromDense({ width: 16 * 20, height: 16 * 30, wrapLongitude: false, gridHash, output: filled(16 * 20, 16 * 30), halo: new Uint8Array(Math.ceil(16 * 20 * 16 * 30 / 8)) });
    expect(wide.blockIds.length).toBeGreaterThan(PAGED_SPARSE_PAGE_BLOCKS);
    const encoded = await encodePagedSparseCoverage(wide, wide, 'ef'.repeat(32), 'cd'.repeat(32));
    expect(encoded.pages[0]!.length).toBe(PAGED_SPARSE_PAGE_BLOCKS * 72);
    expect(encoded.root.pages[0]!.blockCount).toBe(PAGED_SPARSE_PAGE_BLOCKS);
    expect(encoded.root.pages[1]!.firstBlock).toBe(PAGED_SPARSE_PAGE_BLOCKS);
    const seam = wide.blockIds[PAGED_SPARSE_PAGE_BLOCKS]!;
    expect(pagedSparsePageIndex(encoded.root, wide.blockIds[PAGED_SPARSE_PAGE_BLOCKS - 1]!)).toBe(0);
    expect(pagedSparsePageIndex(encoded.root, seam)).toBe(1);
    decodePagedSparsePage(encoded.pages[1]!, encoded.root.pages[1]!.blockCount);
    expect(lookupPagedSparseBlock(encoded.pages[0]!, seam)).toBeNull();
    expect(lookupPagedSparseBlock(encoded.pages[1]!, seam)?.prefixStoredCells).toBeGreaterThan(0);
  });
});

function filled(width: number, height: number): Uint8Array {
  const cells = width * height, bytes = new Uint8Array(Math.ceil(cells / 8)).fill(0xff);
  if (cells % 8) bytes[bytes.length - 1] = (1 << (cells % 8)) - 1;
  return bytes;
}
