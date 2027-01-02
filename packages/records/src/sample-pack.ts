import type { ForecastSurfaceV5 } from '@av/contracts/publication';
import { CELL_BYTES, MAX_PACK_CHANNELS, SAMPLE_BLOCK_SIZE } from '@av/contracts/format';
import type { Grid } from '@av/contracts/geometry';
import type { Cell, SamplePlan } from '@av/contracts/sample-reduction';

type PublishedShard = ForecastSurfaceV5['samples']['shards'][number];
export interface SampleGroup {
  readonly group: number;
  readonly firstFrame: number;
  readonly frameCount: number;
  readonly channelCount: number;
  readonly shards: readonly PublishedShard[];
}

/** Frame groups and their block shards in packed read order. */
export function sampleGroups(surface: ForecastSurfaceV5): readonly SampleGroup[] {
  const groups = new Map<number, PublishedShard[]>();
  for (const shard of surface.samples.shards) {
    const group = groups.get(shard.group);
    if (group) group.push(shard);
    else groups.set(shard.group, [shard]);
  }
  return [...groups.values()].map(shards => {
    const { group, firstFrame, frameCount } = shards[0]!;
    shards.sort((a, b) => a.blockShard - b.blockShard);
    return { group, firstFrame, frameCount, channelCount: frameCount * surface.layers.length, shards };
  }).sort((a, b) => a.group - b.group);
}

export interface PackedSamplePlan {
  readonly byteRange: { offset: number; length: number };
  readonly channelCount: number;
  readonly recordBytes: number;
  readonly channels: readonly number[];
  readonly contributorRanks: readonly number[];
}

/** Decode one channel in the original contributor order; repeated wrap contributors remain repeated. */
export function packedCellsFromRange(plan: PackedSamplePlan, bytes: Uint8Array, channel: number): Cell[] {
  if (!plan.channels.includes(channel)) throw new RangeError('Channel was not requested by pack plan');
  return channelCells(plan, scalarView(plan, bytes), channel);
}

/** Decode every selected channel, in `plan.channels` order, as `packedCellsFromRange` decodes one. */
export function packedChannelCellsFromRange(plan: PackedSamplePlan, bytes: Uint8Array): Cell[][] {
  const view = scalarView(plan, bytes);
  return plan.channels.map(channel => channelCells(plan, view, channel));
}

function scalarView(plan: PackedSamplePlan, bytes: Uint8Array): DataView {
  if (plan.recordBytes !== CELL_BYTES) throw new RangeError('Scalar decoding requires five-byte records');
  if (bytes.byteLength !== plan.byteRange.length) throw new RangeError('Unexpected packed range byte count');
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function channelCells(plan: PackedSamplePlan, view: DataView, channel: number): Cell[] {
  return plan.contributorRanks.map(rank => {
    const offset = (rank * plan.channelCount + channel) * CELL_BYTES - plan.byteRange.offset;
    if (offset < 0 || offset + CELL_BYTES > view.byteLength) throw new RangeError('Cell outside packed range');
    return { value: view.getFloat32(offset, true), flags: view.getUint8(offset + 4) };
  });
}

/** Borrow one record per contributor in the original sample order. */
export function packedRecordsFromRange(plan: PackedSamplePlan, bytes: Uint8Array, channel: number): Uint8Array[] {
  assertRecordBytes(plan.recordBytes);
  if (!plan.channels.includes(channel)) throw new RangeError('Channel was not requested by pack plan');
  if (bytes.byteLength !== plan.byteRange.length) throw new RangeError('Unexpected packed range byte count');
  return plan.contributorRanks.map(rank => {
    const offset = (rank * plan.channelCount + channel) * plan.recordBytes - plan.byteRange.offset;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset + plan.recordBytes > bytes.byteLength) throw new RangeError('Cell outside packed range');
    return bytes.subarray(offset, offset + plan.recordBytes);
  });
}

export const SAMPLE_SHARD_TARGET_BYTES = 64 * 1024 * 1024;
export const MAX_PACK_RECORD_BYTES = 4096;

function assertRecordBytes(recordBytes: number): void {
  if (!Number.isSafeInteger(recordBytes) || recordBytes < 1 || recordBytes > MAX_PACK_RECORD_BYTES) throw new RangeError('Invalid pack record width');
}

export interface ShardedSampleBlock {
  readonly slot: number;
  readonly row: number;
  readonly column: number;
  readonly width: number;
  readonly height: number;
  readonly shard: number;
  readonly byteOffset: number;
  readonly byteLength: number;
}

interface SampleShard {
  readonly firstBlock: number;
  readonly blockCount: number;
  readonly byteLength: number;
}

export interface ShardedSamplePackLayout {
  readonly grid: Pick<Grid, 'width' | 'height' | 'wrapLongitude'>;
  readonly channelCount: number;
  readonly recordBytes: number;
  readonly blockCount: number;
  readonly storedCells: number;
  readonly byteLength: number;
  readonly indexBytes: number;
  readonly shards: readonly SampleShard[];
  block(ordinal: number): ShardedSampleBlock;
  blockFor(gridIndex: number): ShardedSampleBlock | null;
}

export function prepareShardedSamplePackLayout(
  grid: Pick<Grid, 'width' | 'height' | 'wrapLongitude'>,
  activeBlocks: Uint32Array,
  channelCount: number,
  shardTargetBytes = SAMPLE_SHARD_TARGET_BYTES,
  recordBytes = CELL_BYTES
): ShardedSamplePackLayout {
  const { width, height, wrapLongitude } = grid, cellCount = width * height;
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 0x7fffffff)
      || !Number.isSafeInteger(cellCount) || cellCount >= 0xffffffff || typeof wrapLongitude !== 'boolean') throw new RangeError('Invalid pack grid');
  if (!Number.isSafeInteger(channelCount) || channelCount < 1 || channelCount > MAX_PACK_CHANNELS) throw new RangeError('Invalid pack channel count');
  assertRecordBytes(recordBytes);
  if (!Number.isSafeInteger(shardTargetBytes) || shardTargetBytes < 1 || shardTargetBytes > SAMPLE_SHARD_TARGET_BYTES) throw new RangeError('Invalid shard target');
  if (!(activeBlocks instanceof Uint32Array)) throw new RangeError('Invalid active blocks');
  const columns = Math.ceil(width / SAMPLE_BLOCK_SIZE), blockSlots = columns * Math.ceil(height / SAMPLE_BLOCK_SIZE);
  const slots = activeBlocks.slice(), offsets = new Uint32Array(slots.length);
  const stride = channelCount * recordBytes;
  const dimensions = (slot: number) => {
    const row = Math.floor(slot / columns) * SAMPLE_BLOCK_SIZE, column = (slot % columns) * SAMPLE_BLOCK_SIZE;
    const coreWidth = Math.min(SAMPLE_BLOCK_SIZE, width - column);
    return { row, column, width: wrapLongitude ? coreWidth + 1 : Math.min(coreWidth + 1, width - column), height: Math.min(SAMPLE_BLOCK_SIZE + 1, height - row) };
  };
  const shards: SampleShard[] = [];
  let storedCells = 0, byteLength = 0, shardLength = 0, firstBlock = 0;
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i]!;
    if (slot >= blockSlots || (i > 0 && slot <= slots[i - 1]!)) throw new RangeError('Invalid active block order');
    const block = dimensions(slot), cells = block.width * block.height, bytes = cells * stride;
    if (bytes > shardTargetBytes) throw new RangeError('Block exceeds shard target');
    if (shardLength && shardLength + bytes > shardTargetBytes) {
      shards.push({ firstBlock, blockCount: i - firstBlock, byteLength: shardLength });
      firstBlock = i; shardLength = 0;
    }
    offsets[i] = shardLength;
    shardLength += bytes; storedCells += cells; byteLength += bytes;
    if (!Number.isSafeInteger(storedCells) || !Number.isSafeInteger(byteLength)) throw new RangeError('Pack offsets exceed safe integers');
  }
  if (shardLength) shards.push({ firstBlock, blockCount: slots.length - firstBlock, byteLength: shardLength });
  const block = (ordinal: number): ShardedSampleBlock => {
    if (!Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal >= slots.length) throw new RangeError('Pack block index out of range');
    const slot = slots[ordinal]!, dims = dimensions(slot);
    let lo = 0, hi = shards.length;
    while (lo < hi) { const mid = Math.floor((lo + hi) / 2); if (shards[mid]!.firstBlock <= ordinal) lo = mid + 1; else hi = mid; }
    return { slot, ...dims, shard: lo - 1, byteOffset: offsets[ordinal]!, byteLength: dims.width * dims.height * stride };
  };
  return {
    grid: { width, height, wrapLongitude }, channelCount, recordBytes, blockCount: slots.length, storedCells, byteLength,
    indexBytes: slots.byteLength + offsets.byteLength, shards, block,
    blockFor(index) {
      if (!Number.isSafeInteger(index) || index < 0 || index >= cellCount) throw new RangeError('Pack cell index out of range');
      const slot = Math.floor(Math.floor(index / width) / SAMPLE_BLOCK_SIZE) * columns + Math.floor((index % width) / SAMPLE_BLOCK_SIZE);
      let lo = 0, hi = slots.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (slots[mid]! < slot) lo = mid + 1; else hi = mid;
      }
      return lo < slots.length && slots[lo] === slot ? block(lo) : null;
    }
  };
}

interface ShardedPackedSamplePlan extends PackedSamplePlan {
  readonly shard: number;
}

function declaredBlockOffset(layout: ShardedSamplePackLayout, owner: ShardedSampleBlock, shards?: readonly { bytes: number }[]): Pick<ShardedSampleBlock, 'shard' | 'byteOffset'> {
  if (!shards) return owner;
  let absolute = owner.byteOffset;
  for (let i = 0; i < owner.shard; i++) absolute += layout.shards[i]!.byteLength;
  let total = 0, selected: Pick<ShardedSampleBlock, 'shard' | 'byteOffset'> | undefined;
  for (const [shard, part] of shards.entries()) {
    const end = total + part.bytes;
    if (!Number.isSafeInteger(part.bytes) || part.bytes < 1 || part.bytes > SAMPLE_SHARD_TARGET_BYTES || !Number.isSafeInteger(end)) throw new RangeError('Invalid declared shard bytes');
    if (absolute >= total && absolute + owner.byteLength <= end) selected = { shard, byteOffset: absolute - total };
    total = end;
  }
  if (total !== layout.byteLength || !selected) throw new RangeError('Declared shards do not contain the complete owner block');
  return selected;
}

/** Declared shard partitions are coverage-bound before reading their planned ranges. */
export function planShardedPackedSample(layout: ShardedSamplePackLayout, sample: SamplePlan, channels: readonly number[], shards?: readonly { bytes: number }[]): ShardedPackedSamplePlan {
  const { width, height, wrapLongitude } = layout.grid, channelCount = layout.channelCount;
  if (!channels.length || new Set(channels).size !== channels.length || channels.some(channel => !Number.isSafeInteger(channel) || channel < 0 || channel >= channelCount)) throw new RangeError('Invalid selected pack channels');
  if (!sample.contributors.length || sample.contributors.length > 4) throw new RangeError('Invalid sample contributor count');
  const firstContributor = sample.contributors[0]!;
  for (const c of sample.contributors) {
    if (!Number.isSafeInteger(c.row) || c.row < 0 || c.row >= height || !Number.isSafeInteger(c.column) || c.column < 0 || c.column >= width
        || c.index !== c.row * width + c.column || !Number.isFinite(c.weight) || c.weight <= 0) throw new RangeError('Invalid sample contributor');
    const dx = wrapLongitude ? (c.column - firstContributor.column + width) % width : c.column - firstContributor.column;
    if (c.row - firstContributor.row < 0 || c.row - firstContributor.row > 1 || dx < 0 || dx > 1) throw new RangeError('Invalid sample neighborhood');
  }
  const owner = layout.blockFor(firstContributor.index);
  if (!owner) throw new RangeError('Sample owner block is outside pack coverage');
  const recordBytes = layout.recordBytes;
  assertRecordBytes(recordBytes);
  const stride = channelCount * recordBytes;
  const partition = declaredBlockOffset(layout, owner, shards);
  const contributorRanks = sample.contributors.map(c => {
    const row = c.row - owner.row, column = wrapLongitude ? (c.column - owner.column + width) % width : c.column - owner.column;
    if (row < 0 || row >= owner.height || column < 0 || column >= owner.width) throw new RangeError('Sample contributor is outside its owner block');
    return partition.byteOffset / stride + row * owner.width + column;
  });
  const first = Math.min(...contributorRanks), last = Math.max(...contributorRanks);
  const firstChannel = Math.min(...channels), lastChannel = Math.max(...channels);
  return {
    shard: partition.shard,
    byteRange: { offset: first * stride + firstChannel * recordBytes, length: (last - first) * stride + (lastChannel - firstChannel + 1) * recordBytes },
    channelCount, recordBytes, channels: [...channels], contributorRanks
  };
}
