import { MAX_SAMPLE_RANGE_BYTES } from '@av/contracts';
import { ensureLive } from './http';
import { fail } from './problem';
import { binaryRead, mapBounded, MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST, readVerifiedRange, type WaitContext } from './resources';

interface ByteRange { offset: number; length: number }
interface Pack { key: string; bytes: number }
export interface PackedRange extends ByteRange { shard: Pack & { sha256: string } }

const missingMessages = { sample: 'Sample shard missing or invalid', profile: 'Profile data is missing' };
type RangeKind = keyof typeof missingMessages;

function validatedRangeLength(range: ByteRange, pack: Pack, kind: RangeKind): number {
  const { offset, length } = range;
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length)
    || !Number.isSafeInteger(offset + length) || offset < 0 || length < 1 || offset + length > pack.bytes) {
    fail(503, 'publication-invalid', `Invalid ${kind} range`);
  }
  return length;
}

async function readPackedRange(
  bucket: R2Bucket, ctx: WaitContext, signal: AbortSignal, expiresAt: string, kind: RangeKind,
  range: PackedRange
): Promise<Uint8Array> {
  const { shard: pack, offset, length } = range;
  const key = `${pack.key}:${pack.sha256}:${offset}:${length}`;
  const bytes = await binaryRead(bucket, key, ownerSignal =>
    readVerifiedRange(bucket, pack.key, pack, offset, length, ctx, ownerSignal, () => fail(503, 'publication-incomplete', missingMessages[kind])), ctx, signal);
  ensureLive(expiresAt);
  return bytes;
}

/** Validate and execute a request's selected v5 ranges before passing bytes to its decoder. */
export async function readPackedRanges<T extends PackedRange>(
  bucket: R2Bucket, ctx: WaitContext, signal: AbortSignal, expiresAt: string, kind: RangeKind,
  ranges: readonly T[], consume: (range: T, bytes: Uint8Array) => void, maxBytes = MAX_SAMPLE_RANGE_BYTES,
  concurrency = MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST
): Promise<void> {
  let total = 0;
  for (const range of ranges) total += validatedRangeLength(range, range.shard, kind);
  if (total > maxBytes) fail(429, 'sample-limit', `Selected ${kind} ranges exceed the byte budget`);

  await mapBounded(ranges, concurrency, signal, async (selected, reads) => {
    consume(selected, await readPackedRange(bucket, ctx, reads, expiresAt, kind, selected));
  });
  signal.throwIfAborted();
}
