import { describe, expect, it } from 'vitest';
import { WIND_INDEX_ENTRIES, WIND_SPAN_MAX_BYTES } from '@av/contracts/wind-data';
import { windSpanRanges } from '../src/wind-data';
import { batchPageSpans } from '../src/xc-estimate';

const KIB = 1024;
const PACK_RANGE_BYTES = 256 * KIB;
const XC_GAP_BYTES = 64 * KIB;

describe('windSpanRanges', () => {
  type SpanInput = { kind?: string; start: number; count: number };
  type ExpectedGroup = {
    kind: string;
    page: number;
    spans: SpanInput[];
    at: number;
    offset: number;
    length: number;
  };
  type Case = {
    name: string;
    spans: SpanInput[];
    chunkBytes: number | number[];
    maxRangeBytes: number;
    maxGapBytes?: number;
    expected: ExpectedGroup[];
  };

  const cases: Case[] = [
    {
      name: 'empty input',
      spans: [],
      chunkBytes: [],
      maxRangeBytes: PACK_RANGE_BYTES,
      expected: []
    },
    {
      name: 'contiguous spans on the same kind and page',
      spans: [
        { kind: 'overview-2', start: 0, count: 2 },
        { kind: 'overview-2', start: 2, count: 3 },
        { kind: 'overview-2', start: 5, count: 1 }
      ],
      chunkBytes: [5120, 5120, 5120],
      maxRangeBytes: PACK_RANGE_BYTES,
      expected: [
        {
          kind: 'overview-2',
          page: 0,
          spans: [
            { kind: 'overview-2', start: 0, count: 2 },
            { kind: 'overview-2', start: 2, count: 3 },
            { kind: 'overview-2', start: 5, count: 1 }
          ],
          at: 0,
          offset: 0,
          length: 6 * 5120
        }
      ]
    },
    {
      name: 'mixed-width spans across kinds and same kind',
      spans: [
        { kind: 'lift-2', start: 0, count: 1 },
        { kind: 'wind', start: 1, count: 2 },
        { kind: 'wind', start: 3, count: 1 }
      ],
      chunkBytes: [6144, 16 * KIB, 32 * KIB],
      maxRangeBytes: PACK_RANGE_BYTES,
      expected: [
        { kind: 'lift-2', page: 0, spans: [{ kind: 'lift-2', start: 0, count: 1 }], at: 0, offset: 0, length: 6144 },
        { kind: 'wind', page: 0, spans: [{ kind: 'wind', start: 1, count: 2 }], at: 6144, offset: 16 * KIB, length: 32 * KIB },
        { kind: 'wind', page: 0, spans: [{ kind: 'wind', start: 3, count: 1 }], at: 6144 + 32 * KIB, offset: 3 * 32 * KIB, length: 32 * KIB }
      ]
    },
    {
      name: 'mixed-kind spans preserve request order and destination offsets',
      spans: [
        { kind: 'overview-2', start: 1, count: 1 },
        { kind: 'lift-2', start: 0, count: 2 },
        { kind: 'overview-2', start: 0, count: 1 },
        { kind: 'overview-2', start: 2, count: 1 }
      ],
      chunkBytes: [5120, 6144, 5120, 5120],
      maxRangeBytes: PACK_RANGE_BYTES,
      expected: [
        { kind: 'overview-2', page: 0, spans: [{ kind: 'overview-2', start: 1, count: 1 }], at: 0, offset: 5120, length: 5120 },
        { kind: 'lift-2', page: 0, spans: [{ kind: 'lift-2', start: 0, count: 2 }], at: 5120, offset: 0, length: 12288 },
        {
          kind: 'overview-2',
          page: 0,
          spans: [
            { kind: 'overview-2', start: 0, count: 1 },
            { kind: 'overview-2', start: 2, count: 1 }
          ],
          at: 5120 + 12288,
          offset: 0,
          length: 3 * 5120
        }
      ]
    },
    {
      name: 'exact gap limit joins and over-limit gap starts a new group',
      spans: [
        { start: 0, count: 1 },
        { start: 5, count: 1 }, // gap = 4 * 16 KiB = 64 KiB (exact limit)
        { start: 11, count: 1 } // gap = 5 * 16 KiB = 80 KiB (over limit)
      ],
      chunkBytes: 16 * KIB,
      maxRangeBytes: WIND_SPAN_MAX_BYTES,
      maxGapBytes: XC_GAP_BYTES,
      expected: [
        {
          kind: '',
          page: 0,
          spans: [
            { start: 0, count: 1 },
            { start: 5, count: 1 }
          ],
          at: 0,
          offset: 0,
          length: 6 * 16 * KIB
        },
        {
          kind: '',
          page: 0,
          spans: [{ start: 11, count: 1 }],
          at: 2 * 16 * KIB,
          offset: 11 * 16 * KIB,
          length: 16 * KIB
        }
      ]
    },
    {
      name: 'exact joined-range limit joins and over-limit range splits',
      spans: [
        { kind: 'wind', start: 0, count: 1 },
        { kind: 'wind', start: 3, count: 1 }, // combined = 4 * 64 KiB = 256 KiB (exact)
        { kind: 'wind', start: 4, count: 1 } // combined = 5 * 64 KiB = 320 KiB (over 256 KiB)
      ],
      chunkBytes: [64 * KIB, 64 * KIB, 64 * KIB],
      maxRangeBytes: PACK_RANGE_BYTES,
      expected: [
        {
          kind: 'wind',
          page: 0,
          spans: [
            { kind: 'wind', start: 0, count: 1 },
            { kind: 'wind', start: 3, count: 1 }
          ],
          at: 0,
          offset: 0,
          length: PACK_RANGE_BYTES
        },
        {
          kind: 'wind',
          page: 0,
          spans: [{ kind: 'wind', start: 4, count: 1 }],
          at: 128 * KIB,
          offset: 256 * KIB,
          length: 64 * KIB
        }
      ]
    },
    {
      name: 'duplicates and partial overlaps start a new group',
      spans: [
        { kind: 'overview-2', start: 2, count: 3 },
        { kind: 'overview-2', start: 4, count: 2 }, // overlaps tile 4
        { kind: 'overview-2', start: 4, count: 2 } // exact duplicate
      ],
      chunkBytes: [5120, 5120, 5120],
      maxRangeBytes: PACK_RANGE_BYTES,
      expected: [
        { kind: 'overview-2', page: 0, spans: [{ kind: 'overview-2', start: 2, count: 3 }], at: 0, offset: 2 * 5120, length: 3 * 5120 },
        { kind: 'overview-2', page: 0, spans: [{ kind: 'overview-2', start: 4, count: 2 }], at: 3 * 5120, offset: 4 * 5120, length: 2 * 5120 },
        { kind: 'overview-2', page: 0, spans: [{ kind: 'overview-2', start: 4, count: 2 }], at: 5 * 5120, offset: 4 * 5120, length: 2 * 5120 }
      ]
    },
    {
      name: 'descending spans split and preserve destination offsets across dropped gaps',
      spans: [
        { kind: 'overview-2', start: 0, count: 1 },
        { kind: 'overview-2', start: 2, count: 2 },
        { kind: 'overview-2', start: 1, count: 1 },
        { kind: 'overview-2', start: 1, count: 1 }
      ],
      chunkBytes: [5120, 5120, 5120, 5120],
      maxRangeBytes: PACK_RANGE_BYTES,
      expected: [
        {
          kind: 'overview-2',
          page: 0,
          spans: [
            { kind: 'overview-2', start: 0, count: 1 },
            { kind: 'overview-2', start: 2, count: 2 }
          ],
          at: 0,
          offset: 0,
          length: 4 * 5120
        },
        { kind: 'overview-2', page: 0, spans: [{ kind: 'overview-2', start: 1, count: 1 }], at: 3 * 5120, offset: 5120, length: 5120 },
        { kind: 'overview-2', page: 0, spans: [{ kind: 'overview-2', start: 1, count: 1 }], at: 4 * 5120, offset: 5120, length: 5120 }
      ]
    },
    {
      name: 'page transition splits at WIND_INDEX_ENTRIES boundary with shard-local offsets',
      spans: [
        { kind: 'fine', start: WIND_INDEX_ENTRIES - 2, count: 2 },
        { kind: 'fine', start: WIND_INDEX_ENTRIES, count: 2 },
        { kind: 'fine', start: WIND_INDEX_ENTRIES + 3, count: 1 }
      ],
      chunkBytes: [8 * KIB, 8 * KIB, 8 * KIB],
      maxRangeBytes: PACK_RANGE_BYTES,
      expected: [
        {
          kind: 'fine',
          page: 0,
          spans: [{ kind: 'fine', start: WIND_INDEX_ENTRIES - 2, count: 2 }],
          at: 0,
          offset: (WIND_INDEX_ENTRIES - 2) * 8 * KIB,
          length: 2 * 8 * KIB
        },
        {
          kind: 'fine',
          page: 1,
          spans: [
            { kind: 'fine', start: WIND_INDEX_ENTRIES, count: 2 },
            { kind: 'fine', start: WIND_INDEX_ENTRIES + 3, count: 1 }
          ],
          at: 2 * 8 * KIB,
          offset: 0,
          length: 4 * 8 * KIB
        }
      ]
    },
    {
      name: 'final partial page computes shard-local offsets relative to page base',
      spans: [
        { kind: 'field-thermal-velocity', start: 2 * WIND_INDEX_ENTRIES + 1, count: 2 },
        { kind: 'field-thermal-velocity', start: 2 * WIND_INDEX_ENTRIES + 5, count: 3 },
        { kind: 'field-thermal-velocity', start: 2 * WIND_INDEX_ENTRIES + 14, count: 1 }
      ],
      chunkBytes: 12 * KIB,
      maxRangeBytes: WIND_SPAN_MAX_BYTES,
      maxGapBytes: XC_GAP_BYTES,
      expected: [
        {
          kind: 'field-thermal-velocity',
          page: 2,
          spans: [
            { kind: 'field-thermal-velocity', start: 2 * WIND_INDEX_ENTRIES + 1, count: 2 },
            { kind: 'field-thermal-velocity', start: 2 * WIND_INDEX_ENTRIES + 5, count: 3 }
          ],
          at: 0,
          offset: 12 * KIB,
          length: 7 * 12 * KIB
        },
        {
          kind: 'field-thermal-velocity',
          page: 2,
          spans: [{ kind: 'field-thermal-velocity', start: 2 * WIND_INDEX_ENTRIES + 14, count: 1 }],
          at: 5 * 12 * KIB,
          offset: 14 * 12 * KIB,
          length: 12 * KIB
        }
      ]
    },
    {
      name: 'unjoinable valid standalone span (> join limit, <= WIND_SPAN_MAX_BYTES) stays intact',
      spans: [
        { kind: 'wind', start: 0, count: 1 },
        { kind: 'wind', start: 1, count: 10 }, // 320 KiB > 256 KiB join limit, <= 1 MiB WIND_SPAN_MAX_BYTES
        { kind: 'wind', start: 11, count: 1 }
      ],
      chunkBytes: [32 * KIB, 32 * KIB, 32 * KIB],
      maxRangeBytes: PACK_RANGE_BYTES,
      expected: [
        { kind: 'wind', page: 0, spans: [{ kind: 'wind', start: 0, count: 1 }], at: 0, offset: 0, length: 32 * KIB },
        { kind: 'wind', page: 0, spans: [{ kind: 'wind', start: 1, count: 10 }], at: 32 * KIB, offset: 32 * KIB, length: 320 * KIB },
        { kind: 'wind', page: 0, spans: [{ kind: 'wind', start: 11, count: 1 }], at: 352 * KIB, offset: 352 * KIB, length: 32 * KIB }
      ]
    }
  ];

  it.each(cases)('$name', ({ spans, chunkBytes, maxRangeBytes, maxGapBytes, expected }) => {
    const groups = windSpanRanges(spans, chunkBytes, { maxRangeBytes, maxGapBytes });
    expect(groups).toEqual(expected);
  });

  it('rejects mismatched per-span width arrays', () => {
    expect(() => windSpanRanges([{ start: 0, count: 1 }], [4096, 4096], { maxRangeBytes: PACK_RANGE_BYTES })).toThrow(RangeError);
  });

  it('keeps XC batchPageSpans safe on overlaps, duplicates, descending spans, and page boundaries', () => {
    expect(batchPageSpans([], 12 * KIB)).toEqual([]);
    expect(batchPageSpans([
      { start: 0, count: 3 },
      { start: 2, count: 2 },
      { start: 2, count: 2 },
      { start: 0, count: 1 },
      { start: WIND_INDEX_ENTRIES - 1, count: 1 },
      { start: WIND_INDEX_ENTRIES, count: 1 }
    ], 12 * KIB)).toEqual([
      [{ start: 0, count: 3 }],
      [{ start: 2, count: 2 }],
      [{ start: 2, count: 2 }],
      [{ start: 0, count: 1 }],
      [{ start: WIND_INDEX_ENTRIES - 1, count: 1 }],
      [{ start: WIND_INDEX_ENTRIES, count: 1 }]
    ]);
  });
});
