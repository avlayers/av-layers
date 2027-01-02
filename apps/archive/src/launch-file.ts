import { deflateRawSync } from 'node:zlib';
import { POINT_NATIVE_SAMPLES, pointSelection, profileWindAtAgl } from '@av/client';
import { CELL_BYTES, STATUS_OUTSIDE, type ManifestV5 } from '@av/contracts';
import { encodeLaunchFile, encodeLaunchTile, LAUNCH_FILE_WIND_AGL_M, LAUNCH_INTERPOLATED, LAUNCH_LAYERS, LAUNCH_READ, launchTileAt, type LaunchTile } from '@av/contracts/launch-file';
import { donorPlan, profileDonorFromPlan, samplingCovered } from '@av/records/sampler';
import { packedChannelCellsFromRange, packedRecordsFromRange, planShardedPackedSample, prepareShardedSamplePackLayout, SAMPLE_SHARD_TARGET_BYTES, sampleGroups } from '@av/records/sample-pack';
import { planSample, publishedReduction, sampleCells, type Sample, type SamplePlan } from '@av/contracts/sample-reduction';
import { readProfileRecord } from '@av/records/profile-pack';
import { readShard, readSurfaceMask, type BuildStore } from './build-reader.js';
import { createLaunchHours, type LaunchHourFiles } from './launch-hours.js';
import { sha256Hex } from './storage.js';

/** The launches lie scattered through every shard, and a read costs money where its bytes don't: far fewer, larger reads. */
const JOINING = { gap: 4 * 1024 * 1024, span: 8 * 1024 * 1024 };

interface Launch { readonly latE5: number; readonly lonE5: number }
interface PlacedLaunch extends Launch { readonly osm: boolean; readonly tile: number; readonly donor: SamplePlan['contributors'][number] | null }

/** The launch file (`@av/contracts/launch-file`) of `manifest`'s build: each launch's point forecast, read from the build's own shards. */
export async function buildLaunchFile(store: BuildStore, manifest: ManifestV5, launches: { readonly sites: string; readonly pge: readonly Launch[]; readonly osm: readonly Launch[] }, signal?: AbortSignal, withHours = false):
  Promise<{ bytes: Uint8Array; tiles: number; launches: number; largestTile: number; hours?: LaunchHourFiles }> {
  const native = manifest.surfaces.find(surface => surface.kind === 'native'), fine = manifest.surfaces.find(surface => surface.kind === 'fine');
  const { sample, profile } = pointSelection({ manifest }, true);
  if (!native?.profiles || !profile) throw new Error(`Build has no native profiles: ${manifest.model}/${manifest.buildId}`);
  const layers = LAUNCH_LAYERS.filter(layer => sample.layers.includes(layer) || profile.layers.includes(layer));
  const nativeMask = await readSurfaceMask(store, native, signal), fineMask = fine && await readSurfaceMask(store, fine, signal);

  // At the model's edge a launch can have the fine surface's lift alone.
  const place = (list: readonly Launch[], osm: boolean): PlacedLaunch[] => list.flatMap(launch => {
    const lat = launch.latE5 / 1e5, lon = launch.lonE5 / 1e5;
    const covered = samplingCovered(nativeMask, lat, lon);
    if (!covered && !(fineMask && samplingCovered(fineMask, lat, lon))) return [];
    const plan = covered ? planSample(native.grid, lat, lon) : null;
    const donor = plan && profileDonorFromPlan(nativeMask.coverage, plan);
    const { x, y } = launchTileAt(lat, lon);
    return [{ ...launch, osm, tile: x << 8 | y, donor }];
  });
  // Launches that share a model cell sit together, so their equal rows deflate away.
  const placed = [...place(launches.pge, false), ...place(launches.osm, true)].sort((a, b) =>
    a.tile - b.tile || Number(a.osm) - Number(b.osm) || (a.donor?.index ?? -1) - (b.donor?.index ?? -1) || a.latE5 - b.latE5 || a.lonE5 - b.lonE5);
  const donors = new Map<number, { plan: SamplePlan; launches: number[] }>();
  for (const [launch, { donor }] of placed.entries()) {
    if (!donor) continue;
    const shared = donors.get(donor.index);
    if (shared) shared.launches.push(launch); else donors.set(donor.index, { plan: donorPlan(donor), launches: [launch] });
  }
  // A small sample budget can omit some of the readings a map mark needs.
  const complete = POINT_NATIVE_SAMPLES.every(layer => !native.layers.includes(layer) || sample.layers.includes(layer));
  const map = withHours && fine && sample.layers.length && complete
    ? createLaunchHours(manifest, launches.sites, nativeMask, placed, profile.layers, sample.layers) : undefined;
  const channelsToRead = map ? [...new Set([...layers, ...profile.layers, ...sample.layers])] : layers;
  const frameCount = manifest.frames.length, hours = placed.length * frameCount;
  const groundM = new Float32Array(placed.length).fill(NaN), aloftMps = new Float32Array(hours).fill(NaN), aloftFromDeg = new Float32Array(hours).fill(NaN);
  const values = layers.map(() => new Float32Array(hours).fill(NaN)), states = layers.map(() => new Uint8Array(hours)), marks = layers.map(() => new Uint8Array(hours));
  const outside: Sample = { value: null, status: STATUS_OUTSIDE, support: 0, interpolated: false };
  const put = (layer: number, hour: number, { value, status, support, interpolated }: Sample) => {
    values[layer]![hour] = value ?? NaN;
    states[layer]![hour] = status | support;
    marks[layer]![hour] = LAUNCH_READ | (interpolated ? LAUNCH_INTERPOLATED : 0);
  };
  const sampled = manifest.frames.map(frame => !sample.frames || sample.frames.has(frame.id));

  for (const [surface, mask] of [[native, nativeMask], ...fine && fineMask ? [[fine, fineMask] as const] : []] as const) {
    const read = channelsToRead.flatMap(layer => surface.layers.includes(layer) ? [{
      index: layers.findIndex(id => id === layer), channel: surface.layers.indexOf(layer),
      reduction: publishedReduction(layer, manifest.descriptors.layers[layer]),
      place: sample.layers.indexOf(layer), cell: surface === native ? profile.layers.indexOf(layer) : -1
    }] : []);
    if (!read.length) continue;
    const plans = placed.map(({ latE5, lonE5 }) => samplingCovered(mask, latE5 / 1e5, lonE5 / 1e5) ? planSample(surface.grid, latE5 / 1e5, lonE5 / 1e5) : null);
    for (const group of sampleGroups(surface)) {
      const layout = prepareShardedSamplePackLayout(surface.grid, mask.coverage.blockIds, group.channelCount, undefined, CELL_BYTES);
      const channels = Array.from({ length: group.frameCount }, (_, frame) => read.map(({ channel }) => frame * surface.layers.length + channel)).flat();
      const fill = (launch: number, plan: SamplePlan | null, cells: ReturnType<typeof packedChannelCellsFromRange> | null) => {
        const donor = surface === native ? placed[launch]!.donor : null;
        const single = donor ? donors.get(donor.index)!.plan : null;
        const donorAt = plan && donor ? plan.contributors.findIndex(cell => cell.index === donor.index) : -1;
        const row = map?.row(launch) ?? -1;
        for (let frame = 0; frame < group.frameCount; frame++) for (const [at, layer] of read.entries()) {
          const index = group.firstFrame + frame, cell = cells?.[frame * read.length + at], hour = row >= 0 ? map?.hours[index] : undefined;
          // The map needs the donor and contributors. The list keeps the final value only.
          if (hour && layer.cell >= 0 && cell && donorAt >= 0) hour.donor(row, layer.cell, cell[donorAt]!);
          if (hour && layer.place >= 0) hour.sample(row, layer.place, plan, cell);
          if (layer.index < 0) continue;
          if (layer.place >= 0 && sampled[index]) put(layer.index, launch * frameCount + index, plan && cell ? sampleCells(plan, cell, layer.reduction) : outside);
          else if (layer.cell >= 0) put(layer.index, launch * frameCount + index, single && donorAt >= 0 && cell ? sampleCells(single, [cell[donorAt]!], layer.reduction) : outside);
        }
      };
      const byShard = new Map<number, { launch: number; plan: SamplePlan; packed: ReturnType<typeof planShardedPackedSample>; byteRange: { offset: number; length: number } }[]>();
      for (const [launch, plan] of plans.entries()) {
        if (!plan) { fill(launch, null, null); continue; }
        const packed = planShardedPackedSample(layout, plan, channels, group.shards), item = { launch, plan, packed, byteRange: packed.byteRange };
        const items = byShard.get(packed.shard);
        if (items) items.push(item); else byShard.set(packed.shard, [item]);
      }
      for (const [shard, items] of byShard) await readShard(store, group.shards[shard]!, items, 'range',
        ({ launch, plan, packed }, bytes) => fill(launch, plan, packedChannelCellsFromRange(packed, bytes)), signal, JOINING);
    }
  }

  for (const group of native.profiles.groups) {
    const layout = prepareShardedSamplePackLayout(native.grid, nativeMask.coverage.blockIds, group.frameCount, SAMPLE_SHARD_TARGET_BYTES, native.profiles.recordBytes);
    const channels = Array.from({ length: group.frameCount }, (_, frame) => frame);
    const byShard = new Map<number, { launches: readonly number[]; packed: ReturnType<typeof planShardedPackedSample>; byteRange: { offset: number; length: number } }[]>();
    for (const { plan, launches } of donors.values()) {
      const packed = planShardedPackedSample(layout, plan, channels, group.shards);
      const item = { launches, packed, byteRange: packed.byteRange }, items = byShard.get(packed.shard);
      if (items) items.push(item); else byShard.set(packed.shard, [item]);
    }
    for (const [shard, items] of byShard) await readShard(store, group.shards[shard]!, items, 'range', ({ launches, packed }, bytes) => {
      for (const frame of channels) {
        const record = packedRecordsFromRange(packed, bytes, frame)[0]!, column = readProfileRecord(record), aloft = profileWindAtAgl(column, LAUNCH_FILE_WIND_AGL_M);
        for (const launch of launches) {
          const row = map?.row(launch) ?? -1;
          if (row >= 0) map?.hours[group.firstFrame + frame]?.column(row, placed[launch]!, placed[launch]!.donor!.index, record);
          if (column.modelTerrainM !== null) groundM[launch] = column.modelTerrainM;
          if (!aloft) continue;
          const hour = launch * frameCount + group.firstFrame + frame;
          aloftMps[hour] = aloft.mps; aloftFromDeg[hour] = aloft.fromDeg;
        }
      }
    }, signal, JOINING);
  }

  const identity = { model: manifest.model, buildId: manifest.buildId, sites: launches.sites, frames: manifest.frames.map(frame => frame.id) }, tiles = [];
  for (let from = 0, to = 0; from < placed.length; from = to) {
    const { tile } = placed[from]!;
    while (to < placed.length && placed[to]!.tile === tile) to++;
    const members = placed.slice(from, to), osm = members.filter(launch => launch.osm).length;
    const part = <T extends Float32Array | Uint8Array>(array: T) => array.subarray(from * frameCount, to * frameCount) as T;
    const bytes = deflateRawSync(encodeLaunchTile({ ...identity, layers, pge: members.length - osm, osm,
      latE5: Int32Array.from(members, launch => launch.latE5), lonE5: Int32Array.from(members, launch => launch.lonE5), groundM: groundM.subarray(from, to),
      aloftMps: part(aloftMps), aloftFromDeg: part(aloftFromDeg), values: values.map(part), states: states.map(part), marks: marks.map(part) } satisfies LaunchTile), { level: 9 });
    tiles.push({ x: tile >> 8, y: tile & 255, bytes, sha256: sha256Hex(bytes) });
  }
  return { ...map && { hours: map.files }, bytes: encodeLaunchFile(identity, tiles), tiles: tiles.length, launches: placed.length, largestTile: tiles.reduce((most, tile) => Math.max(most, tile.bytes.length), 0) };
}
