import { expect, it } from 'vitest';
import type { GeographicBounds, Grid } from '@av/contracts/geometry';
import { encodeTileMask, fieldLayout, fieldLevelOffsets, fieldStrides, liftOverviewStrides, overviewStrides, windLayout, windOverviewLayout, WIND_OVERVIEW_MODES, type FrameLayout } from '@av/contracts/wind-data';
import { batchFrameSpans, packSpan, packSpans, packTiles } from './client-pack-plan.ts';
import { tilesForBounds } from './client-wind-sampling.ts';
import { spanStripe } from './client-wind-transport.ts';

const fine: Grid = { kind: 'regular-latlon', width: 1024, height: 512, lon0: 0, lat0: 0, dx: 0.02, dy: 0.02, earthRadiusM: 6371000, wrapLongitude: false };
const native: Grid = { ...fine, width: 256, height: 128, dx: 0.08, dy: 0.08 };
const shards = [{ bytes: 1, count: 1 }];
/** Every fine tile but the first is stored. */
const fineTotal = windLayout(fine.width, fine.height, 64).total, present = new Uint8Array(Math.ceil(fineTotal / 8)).fill(0xff);
present[0] = 0xfe;
const layout: FrameLayout = {
  version: 6, levels: 20, tileSize: 16, fineTileSize: 64, fineMask: encodeTileMask(present, fineTotal), wind: shards, fine: shards,
  overview: overviewStrides(native).map(stride => ({ stride, shards })),
  lift: liftOverviewStrides(fine).map(stride => ({ stride, shards })),
  fields: [{ layer: 'precip-rate', scale: 100, offset: 0, levels: fieldStrides(native).map(stride => ({ stride })), shards }]
};
const pack: GeographicBounds = [4, 2, 6, 4];
const tiles = packTiles(layout, { native, fine }, pack, { detail: [[4.9, 2.9, 5.1, 3.1]] });
const ids = (kind: string) => tiles.filter(tile => tile.kind === kind).map(tile => tile.tile);

it('holds every chunk a view inside the pack requests', () => {
  for (const view of [pack, [4.2, 2.1, 5.3, 3.9], [5.5, 3.5, 6, 4]] as GeographicBounds[]) {
    expect(ids('fine')).toEqual(expect.arrayContaining(tilesForBounds(fine, view, 64, 2)!.map(tile => tile - 1)));
    for (const { stride } of layout.lift) expect(ids(`lift-${stride}`)).toEqual(expect.arrayContaining(tilesForBounds(fine, view, 32 * stride, 2 * stride)!.map(tile => stride === 2 ? tile - 1 : tile)));
    const offsets = fieldLevelOffsets(native, layout.fields![0]!.levels);
    for (const [index, { stride }] of layout.fields![0]!.levels.entries()) expect(ids('field-precip-rate')).toEqual(expect.arrayContaining(tilesForBounds(native, view, 64 * stride, 2 * stride)!.map(tile => offsets[index]! + tile)));
  }
  expect(fieldLayout(native, 1).total).toBeGreaterThan(ids('field-precip-rate').length);
});

it('leaves out fields only the online map reads', () => {
  const pressure = { ...layout.fields![0]!, layer: 'mslp-hpa' };
  const kinds = new Set(packTiles({ ...layout, fields: [...layout.fields!, pressure] }, { native, fine }, pack).map(tile => tile.kind));
  expect(kinds.has('field-precip-rate')).toBe(true);
  expect(kinds.has('field-mslp-hpa')).toBe(false);
});

it('holds every height of the finest wind overview and native wind only for detail areas', () => {
  const finest = layout.overview![0]!.stride, shape = windOverviewLayout(native, finest), covered = tilesForBounds(native, pack, 32 * finest, 2 * finest)!;
  expect(shape.modes).toBe(WIND_OVERVIEW_MODES);
  expect(ids(`overview-${finest}`)).toEqual(Array.from({ length: WIND_OVERVIEW_MODES }, (_, mode) => covered.map(tile => mode * shape.tiles + tile)).flat());
  expect(tiles.some(tile => tile.kind.startsWith('overview-') && tile.kind !== `overview-${finest}`)).toBe(false);
  // A pack too wide for 64 tiles of a level also holds the next one, which a view of the whole pack loads.
  const big: Grid = { ...native, width: 8192, height: 4096, dx: 0.01, dy: 0.01 }, box: GeographicBounds = [1, 1, 60, 39];
  const strides = overviewStrides(big), fits = strides.findIndex(stride => tilesForBounds(big, box, 32 * stride, 2 * stride) !== null);
  const kinds = new Set(packTiles({ ...layout, overview: strides.map(stride => ({ stride, shards })), fields: [] }, { native: big, fine }, box).map(tile => tile.kind).filter(kind => kind.startsWith('overview-')));
  expect(fits).toBeGreaterThan(0);
  expect([...kinds].sort()).toEqual(strides.slice(0, fits + 1).map(stride => `overview-${stride}`).sort());
  expect(ids('wind')).toEqual(tilesForBounds(native, [4.9, 2.9, 5.1, 3.1], 16, 2));
  expect(packTiles(layout, { native, fine }, pack).some(tile => tile.kind === 'wind')).toBe(false);
});

it('groups chunks into the transport spans', () => {
  const spans = packSpans(tiles);
  expect(spans.flatMap(span => Array.from({ length: span.last - span.first + 1 }, (_, index) => `${span.kind}/${span.first + index}`))).toEqual(tiles.map(tile => `${tile.kind}/${tile.tile}`));
  for (const span of spans) {
    expect(Math.floor(span.first / spanStripe(span.bytes))).toBe(Math.floor(span.last / spanStripe(span.bytes)));
    expect((span.last - span.first + 1) * span.bytes).toBeLessThanOrEqual(1024 * 1024);
  }
});

it('rejects a box wider than half the globe', () => {
  expect(() => packTiles(layout, { native, fine }, [-91, 0, 90, 10])).toThrow(RangeError);
});

it('keeps offline frame batches in order across span, byte and query limits', () => {
  const spans = Array.from({ length: 25 }, (_, i) => ({ kind: 'fine', first: i * 2, last: i * 2, bytes: 1024, steps: i }));
  const batches = batchFrameSpans(spans);
  expect(batches.map(batch => batch.length)).toEqual([24, 1]);
  expect(batches.flat()).toEqual(spans);
  expect(batches[1]!.map(packSpan)).toEqual(['fine:48']);
  const large = { ...spans[0]!, last: 1, bytes: 128 * 1024 };
  expect(batchFrameSpans([large, spans[1]!]).map(batch => batch.length)).toEqual([1, 1]);
  // Each range costs 75 characters including its separator.
  const range = { ...spans[0]!, kind: 'field-' + 'a'.repeat(56), first: 10000, last: 10001 };
  expect(packSpan(range).length + 1).toBe(75);
  const full = Array.from({ length: 24 }, () => range);
  expect(batchFrameSpans(full)).toHaveLength(1);
  expect(batchFrameSpans([...full.slice(0, 23), { ...range, kind: range.kind + 'b' }]).map(batch => batch.length)).toEqual([23, 1]);
});
