import { link, lstat, mkdir, mkdtemp, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CELL_BYTES, SAMPLE_BLOCK_SIZE, type Grid } from '@av/contracts';
import { prepareShardedSamplePackLayout, type ShardedSamplePackLayout } from '@av/forecast';
import { BUILD_BUDGETS, MAX_V5_SHARD_BYTES } from './capacity.js';
import { runConcurrent } from './concurrent.js';
import { writeImmutable, type ObjectReceipt } from './immutable-upload.js';
import { createLocalFileReader, localPath, sha256 } from './local-file.js';
import { mergeShardedSamplePacks, sampleShardKey, type ShardedSamplePackInput } from './sample-pack-v5.js';
import type { ObjectStorage } from './storage.js';

const SERVING_GROUP_FRAMES = 24;

interface HourSampleShard {
  readonly key: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly firstBlock: number;
  readonly blockCount: number;
  readonly storedCells: number;
}

export interface HourSamplePart {
  readonly firstFrame: number;
  readonly frameCount: number;
  readonly shards: readonly HourSampleShard[];
}

interface ServingSampleShard {
  readonly group: number;
  readonly firstFrame: number;
  readonly frameCount: number;
  readonly blockShard: number;
  readonly firstBlock: number;
  readonly blockCount: number;
  readonly storedCells: number;
  readonly bytes: number;
  readonly key: string;
  readonly sha256: string;
}

interface ServingPlan {
  readonly model: string;
  readonly buildId: string;
  readonly surfaceId: string;
  readonly grid: Pick<Grid, 'width' | 'height' | 'wrapLongitude'>;
  readonly blockIds: Uint32Array;
  readonly layers: number;
  readonly parts: readonly HourSamplePart[];
}

interface PlannedSource {
  readonly partIndex: number;
  readonly sourceFrame: number;
  readonly frames: number;
}

type PlannedShard = Omit<ServingSampleShard, 'sha256'>;

interface PlannedGroup {
  readonly group: number;
  readonly firstFrame: number;
  readonly frameCount: number;
  readonly layout: ShardedSamplePackLayout;
  readonly sources: readonly PlannedSource[];
  readonly shards: readonly PlannedShard[];
}

/** Lane caps, largest first; staging and uploads each take up to the cap their work needs, and each remote lane reserves four shard copies. */
const TRANSFER_LANES = [4, 2, 1] as const;

interface ServingTransfers { readonly stage: number; readonly upload: number; readonly workingBytes: number; readonly lanes: number }

/** Pick lanes for the whole invocation from its largest group so reader buffers stay covered across groups. */
function servingTransfers(input: ServingPlan, groups: readonly PlannedGroup[], localInputs: ReadonlySet<string>, remote: boolean, mergeBytes: number, availableBytes: number, caps: readonly number[] = TRANSFER_LANES): ServingTransfers {
  // Borrowed local/upload buffer plus bounded SDK body, concatenation and transport storage.
  const lane = 4 * MAX_V5_SHARD_BYTES;
  if (!remote) {
    if (lane + mergeBytes > availableBytes) throw new Error('Serving compaction exceeds memory budget');
    return { stage: 1, upload: 0, workingBytes: lane + mergeBytes, lanes: 1 };
  }
  const staged = new Set<number>();
  let stageWork = 0, uploadWork = 1;
  for (const group of groups) {
    const fresh = group.sources.filter(source => !staged.has(source.partIndex));
    for (const source of fresh) staged.add(source.partIndex);
    stageWork = Math.max(stageWork, fresh.reduce((n, source) => n + input.parts[source.partIndex]!.shards.filter(shard => !localInputs.has(shard.key)).length, 0));
    uploadWork = Math.max(uploadWork, group.shards.length);
  }
  for (const lanes of caps) {
    // One stage, one merge and one upload run together. Hard links take a stage lane and no buffer.
    const downloads = Math.min(lanes, stageWork), upload = Math.min(lanes, uploadWork), workingBytes = lane * downloads + lane * upload + mergeBytes;
    if (workingBytes <= availableBytes) return { stage: Math.max(1, downloads), upload, workingBytes, lanes };
  }
  throw new Error('Serving compaction exceeds memory budget');
}

function assertHourLayout(layout: ShardedSamplePackLayout, shards: readonly HourSampleShard[]): void {
  if (layout.shards.length !== shards.length) throw new Error('Forecast shard surface layout mismatch');
  for (const [index, shard] of layout.shards.entries()) {
    const item = shards[index]!, cells = shard.byteLength / (layout.channelCount * layout.recordBytes);
    if (item.firstBlock !== shard.firstBlock || item.blockCount !== shard.blockCount || item.bytes !== shard.byteLength || item.storedCells !== cells) {
      throw new Error('Forecast shard surface layout mismatch');
    }
  }
}

function planGroups(input: ServingPlan): PlannedGroup[] {
  if (!input.parts.length || input.parts[0]!.firstFrame !== 0 || !Number.isSafeInteger(input.layers) || input.layers < 1) throw new Error('Sample serving groups must start at frame 0');
  let cursor = 0;
  for (const part of input.parts) {
    if (part.firstFrame !== cursor || !Number.isSafeInteger(part.frameCount) || part.frameCount < 1) throw new Error('Sample serving group has a frame gap');
    cursor += part.frameCount;
  }
  const layoutsByFrameCount = new Map<number, ShardedSamplePackLayout>();
  function layoutForFrames(frameCount: number): ShardedSamplePackLayout {
    const existing = layoutsByFrameCount.get(frameCount);
    if (existing) return existing;
    const layout = prepareShardedSamplePackLayout(input.grid, input.blockIds, frameCount * input.layers, MAX_V5_SHARD_BYTES);
    layoutsByFrameCount.set(frameCount, layout);
    return layout;
  }
  for (const part of input.parts) assertHourLayout(layoutForFrames(part.frameCount), part.shards);
  const groups: PlannedGroup[] = [];
  for (let firstFrame = 0, group = 0; firstFrame < cursor; group++) {
    const frameCount = Math.min(SERVING_GROUP_FRAMES, cursor - firstFrame), end = firstFrame + frameCount;
    const sources: PlannedSource[] = [];
    let covered = firstFrame;
    for (const [partIndex, part] of input.parts.entries()) {
      const from = Math.max(part.firstFrame, firstFrame), to = Math.min(part.firstFrame + part.frameCount, end);
      if (from >= to) continue;
      if (from !== covered) throw new Error('Sample serving group has a frame gap');
      sources.push({ partIndex, sourceFrame: from - part.firstFrame, frames: to - from });
      covered = to;
    }
    if (covered !== end) throw new Error('Sample serving group has a frame gap');
    const layout = layoutForFrames(frameCount);
    const shards = layout.shards.map((shard, blockShard): PlannedShard => ({
      group, firstFrame, frameCount, blockShard, firstBlock: shard.firstBlock, blockCount: shard.blockCount,
      storedCells: shard.byteLength / (layout.channelCount * CELL_BYTES), bytes: shard.byteLength,
      key: sampleShardKey(input.model, input.buildId, input.surfaceId, blockShard, group)
    }));
    groups.push({ group, firstFrame, frameCount, layout, sources, shards });
    firstFrame = end;
  }
  return groups;
}

export function servingSampleShards(input: ServingPlan): PlannedShard[] {
  return planGroups(input).flatMap(group => group.shards);
}

/** Additional disk holds outputs and live remote inputs; local inputs use hardlinks. @internal */
export function servingGroupResources(input: ServingPlan, localInputs: ReadonlySet<string> = new Set(), remoteUploads = true): { diskBytes: number; workingBytes: number; sourceBytes: number; outputBytes: number; stageLanes: number; uploadLanes: number } {
  const groups = planGroups(input), estimate = estimateGroupResources(input, groups, localInputs);
  const transfers = servingTransfers(input, groups, localInputs, remoteUploads, estimate.mergeBytes, BUILD_BUDGETS.workingSetBytes);
  return { diskBytes: estimate.diskBytes, workingBytes: transfers.workingBytes, sourceBytes: estimate.sourceBytes, outputBytes: estimate.outputBytes, stageLanes: transfers.stage, uploadLanes: transfers.upload };
}

function estimateGroupResources(input: ServingPlan, groups: readonly PlannedGroup[], localInputs: ReadonlySet<string>) {
  const partBytes = input.parts.map(part => part.shards.reduce((n, shard) => n + shard.bytes, 0));
  const stagedBytes = input.parts.map(part => part.shards.reduce((n, shard) => n + (localInputs.has(shard.key) ? 0 : shard.bytes), 0));
  const lastUse = input.parts.map((_, index) => Math.max(...groups.filter(group => group.sources.some(source => source.partIndex === index)).map(group => group.group)));
  const staged = new Set<number>();
  let diskBytes = 0, outputBytes = 0, sourceBytes = 0, mergeBytes = 0;
  for (const [index, group] of groups.entries()) {
    for (const source of group.sources) if (!staged.has(source.partIndex)) { staged.add(source.partIndex); sourceBytes += partBytes[source.partIndex]!; }
    // Merge of this group overlaps staging of the next, so both sets of inputs are on disk with this group's output.
    const present = new Set(staged);
    const next = groups[index + 1];
    if (next) for (const source of next.sources) present.add(source.partIndex);
    const retained = [...present].reduce((n, part) => n + stagedBytes[part]!, 0);
    outputBytes += group.layout.byteLength;
    diskBytes = Math.max(diskBytes, outputBytes + retained);
    mergeBytes = Math.max(mergeBytes, (SAMPLE_BLOCK_SIZE + 1) ** 2 * CELL_BYTES * (group.layout.channelCount + group.sources.reduce((n, source) => n + input.parts[source.partIndex]!.frameCount * input.layers, 0)));
    for (const part of staged) if (lastUse[part] === group.group) staged.delete(part);
  }
  if (![diskBytes, sourceBytes, outputBytes, mergeBytes].every(Number.isSafeInteger) || outputBytes > BUILD_BUDGETS.numericBytes || sourceBytes > BUILD_BUDGETS.numericBytes) throw new Error('Serving sample bytes exceed build budget');
  return { diskBytes, sourceBytes, outputBytes, mergeBytes, lastUse };
}

type ServingInput = ServingPlan & { root: string; store?: ObjectStorage; signal?: AbortSignal };
interface ServingResult { shards: ServingSampleShard[]; objects: ObjectReceipt[]; phasesMs: { stageMs: number; mergeMs: number; uploadMs: number } }
interface InspectedSurface {
  readonly input: ServingInput;
  readonly groups: readonly PlannedGroup[];
  readonly localInputs: ReadonlySet<string>;
  readonly replacedBytes: number;
  readonly resources: ReturnType<typeof estimateGroupResources>;
}

/** Plans groups and finds local inputs and outputs of an earlier attempt. */
async function inspectSurface(input: ServingInput): Promise<InspectedSurface> {
  const groups = planGroups(input), localInputs = new Set<string>();
  input.signal?.throwIfAborted();
  await mkdir(input.root, { recursive: true });
  for (const part of input.parts) for (const shard of part.shards) {
    input.signal?.throwIfAborted();
    try {
      const file = await stat(localPath(input.root, shard.key));
      if (!file.isFile() || file.size !== shard.bytes) throw new Error(`Local sample hour shard changed: ${shard.key}`);
      localInputs.add(shard.key);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  // Outputs left by an earlier attempt are replaced below, so their space counts as available.
  let replacedBytes = 0;
  for (const group of groups) for (const shard of group.shards) {
    try {
      // Only a plain single-link file frees its blocks when removed.
      const file = await lstat(localPath(input.root, shard.key));
      if (file.isFile() && file.nlink === 1) replacedBytes += file.size;
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  return { input, groups, localInputs, replacedBytes, resources: estimateGroupResources(input, groups, localInputs) };
}

/** Free disk plus reclaimable outputs covers every surface's peak additional bytes. */
async function fitsDisk(surfaces: readonly InspectedSurface[]): Promise<boolean> {
  const disk = await statfs(surfaces[0]!.input.root);
  return surfaces.reduce((n, surface) => n + surface.replacedBytes - surface.resources.diskBytes, disk.bavail * disk.bsize) >= 0;
}

const transfersFor = (surface: InspectedSurface, availableBytes: number, caps?: readonly number[]): ServingTransfers =>
  servingTransfers(surface.input, surface.groups, surface.localInputs, !!surface.input.store, surface.resources.mergeBytes, availableBytes, caps);

/** Stage each verified input once; merger cursors retain only individual blocks. */
export async function writeServingGroups(input: ServingInput): Promise<ServingResult> {
  return compactAlone(await inspectSurface(input));
}

async function compactAlone(surface: InspectedSurface): Promise<ServingResult> {
  if (!await fitsDisk([surface])) throw new Error(`Insufficient serving compaction disk: requires ${surface.resources.diskBytes} bytes`);
  return compactSurface(surface, transfersFor(surface, BUILD_BUDGETS.workingSetBytes - process.memoryUsage().rss));
}

/**
 * Lanes for running every surface at once: the largest shared cap whose combined working bytes fit, provided the
 * surfaces together keep at least the largest cap any surface gets alone. Undefined means run them in sequence.
 */
function concurrentTransfers(surfaces: readonly InspectedSurface[], availableBytes: number): ServingTransfers[] | undefined {
  let solo: number;
  try { solo = Math.max(...surfaces.map(surface => transfersFor(surface, availableBytes).lanes)); }
  catch { return undefined; }
  for (const cap of TRANSFER_LANES) {
    if (cap * surfaces.length < solo) return undefined;
    const transfers = surfaces.map(surface => transfersFor(surface, Infinity, [cap]));
    if (transfers.reduce((n, transfer) => n + transfer.workingBytes, 0) <= availableBytes) return transfers;
  }
  return undefined;
}

/** Writes surfaces that share one root, results in input order; concurrent when admitted together, else in sequence. */
export async function writeServingSurfaces(inputs: readonly ServingInput[]): Promise<ServingResult[]> {
  const surfaces: InspectedSurface[] = [];
  for (const input of inputs) surfaces.push(await inspectSurface(input));
  const together = surfaces.length > 1 && await fitsDisk(surfaces)
    ? concurrentTransfers(surfaces, BUILD_BUDGETS.workingSetBytes - process.memoryUsage().rss) : undefined;
  if (!together) {
    const results: ServingResult[] = [];
    for (const surface of surfaces) results.push(await compactAlone(surface));
    return results;
  }
  // A failed surface stops its sibling; both drain and clean up before the first failure is thrown.
  const stop = new AbortController();
  let failure: { error: unknown } | undefined;
  const settled = await Promise.allSettled(surfaces.map((surface, index) => {
    const signal = surface.input.signal ? AbortSignal.any([surface.input.signal, stop.signal]) : stop.signal;
    return compactSurface({ ...surface, input: { ...surface.input, signal } }, together[index]!).catch((error: unknown) => {
      if (!failure) { failure = { error }; stop.abort(error); }
      throw error;
    });
  }));
  if (failure) throw failure.error;
  return settled.map(result => (result as PromiseFulfilledResult<ServingResult>).value);
}

async function compactSurface(surface: InspectedSurface, transfers: ServingTransfers): Promise<ServingResult> {
  const { input, groups, localInputs, resources } = surface;
  // These canonical outputs belong to this compaction attempt; immutable remote keys remain protected.
  for (const group of groups) for (const shard of group.shards) await rm(localPath(input.root, shard.key), { force: true });
  const staging = await mkdtemp(join(input.root, '.serving-'));
  const readers = Array.from({ length: transfers.upload }, () => createLocalFileReader(MAX_V5_SHARD_BYTES));
  const staged = new Set<number>(), { lastUse } = resources;
  const shards: ServingSampleShard[] = [], objects: ObjectReceipt[] = [];
  const phasesMs = { stageMs: 0, mergeMs: 0, uploadMs: 0 };
  const stop = new AbortController();
  const onParentAbort = () => { if (!stop.signal.aborted) stop.abort(input.signal?.reason); };
  input.signal?.addEventListener('abort', onParentAbort);
  const throwIfStopped = (): void => { input.signal?.throwIfAborted(); stop.signal.throwIfAborted(); if (failure) throw failure; };
  async function stage(hour: HourSampleShard): Promise<void> {
    throwIfStopped();
    const destination = localPath(staging, hour.key);
    await mkdir(dirname(destination), { recursive: true });
    if (localInputs.has(hour.key)) {
      await link(localPath(input.root, hour.key), destination);
      return;
    }
    if (!input.store) throw new Error(`Missing sample hour shard ${hour.key}`);
    const object = await input.store.get(hour.key, undefined, hour.bytes, stop.signal);
    throwIfStopped();
    if (!object || object.bytes.byteLength !== hour.bytes || sha256(object.bytes) !== hour.sha256) throw new Error(`Sample hour shard hash mismatch: ${hour.key}`);
    await writeFile(destination, object.bytes, { flag: 'wx', signal: stop.signal });
  }
  let failure: unknown;
  const pending: Promise<void>[] = [];
  const track = (task: Promise<unknown>): Promise<unknown> => {
    // A failed stage must not cancel a merge or upload that already started: its output is a completed group.
    pending.push(task.then(() => undefined, (error: unknown) => { failure ??= error; }));
    return task;
  };
  // One stage, one merge and one upload. Group g+1 stages while g merges, and g uploads while g+1 merges.
  let stageGate: Promise<unknown> = Promise.resolve(), mergeGate: Promise<unknown> = Promise.resolve(), uploadGate: Promise<unknown> = Promise.resolve();
  try {
    for (const group of groups) {
      const stageTask = track(stageGate.then(async () => {
        throwIfStopped();
        const started = Date.now();
        const fresh = group.sources.filter(source => !staged.has(source.partIndex)).map(source => source.partIndex);
        await runConcurrent(fresh.flatMap(index => input.parts[index]!.shards), transfers.stage, stage);
        for (const index of fresh) staged.add(index);
        phasesMs.stageMs += Date.now() - started;
      }));
      const mergeTask = track(Promise.all([stageTask, mergeGate]).then(async () => {
        throwIfStopped();
        const started = Date.now();
        const sources: ShardedSamplePackInput[] = group.sources.map(source => ({ root: staging,
          channelCount: input.parts[source.partIndex]!.frameCount * input.layers,
          selection: { firstChannel: source.sourceFrame * input.layers, channelCount: source.frames * input.layers },
          shards: input.parts[source.partIndex]!.shards }));
        const merged = await mergeShardedSamplePacks(group.layout, sources,
          { root: input.root, model: input.model, buildId: input.buildId, surfaceId: input.surfaceId, group: group.group, role: 'serving' }, { signal: stop.signal });
        phasesMs.mergeMs += Date.now() - started;
        for (const [index, shard] of merged.entries()) shards.push({ ...group.shards[index]!, sha256: shard.sha256 });
        for (const index of [...staged]) if (lastUse[index] === group.group) {
          for (const hour of input.parts[index]!.shards) await rm(localPath(staging, hour.key), { force: true });
          staged.delete(index);
        }
        return merged;
      }));
      const uploadTask = track(Promise.all([mergeTask, uploadGate]).then(async () => {
        const merged = await mergeTask as Awaited<ReturnType<typeof mergeShardedSamplePacks>>;
        if (!input.store) return;
        input.signal?.throwIfAborted();
        stop.signal.throwIfAborted();
        const started = Date.now();
        const uploaded: ObjectReceipt[] = new Array(merged.length);
        await runConcurrent([...merged.entries()], readers.length, async ([index, shard]) => {
          input.signal?.throwIfAborted();
          stop.signal.throwIfAborted();
          const read = readers.pop()!;
          try {
            uploaded[index] = await read(localPath(input.root, shard.key), shard.bytes,
              bytes => writeImmutable(input.store!, shard.key, bytes, { contentType: 'application/octet-stream', signal: stop.signal, expectedSha256: shard.sha256, requireDigestMetadata: true }), stop.signal);
          } finally { readers.push(read); }
        });
        objects.push(...uploaded);
        phasesMs.uploadMs += Date.now() - started;
      }));
      stageGate = stageTask; mergeGate = mergeTask; uploadGate = uploadTask;
    }
    await Promise.all(pending);
    if (failure) throw failure;
    return { shards, objects, phasesMs };
  } finally {
    input.signal?.removeEventListener('abort', onParentAbort);
    if (!stop.signal.aborted) stop.abort();
    await Promise.allSettled(pending);
    await rm(staging, { recursive: true, force: true });
  }
}
