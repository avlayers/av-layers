/** What the page of a place loads from a run, for some frames: the air over the cell of the model, and the values at the place itself. */
import {
  hasNativeProfiles,
  pointLiftExpectation,
  pointSelection,
  type ApiClient,
  type FrameSample,
  type PinnedBuild,
  type PointFrame,
  type RequestDemand
} from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import type { LatLon } from '@av/pilot';
import { perObject } from '@av/air/cache';

/** The values that a page has at the place, not at the centre of its cell, as in `pointSelection` of @av/client. */
const AT_PLACE: readonly LayerId[] = [
  'wind-10m-u',
  'wind-10m-v',
  'wind-gust-10m',
  'thermal-velocity',
  'surface-lcl-msl'
];
interface Layers {
  /** Of the profile of a cell. */
  readonly cell: readonly LayerId[];
  /** Of the samples at a place. Only the frames with a map of the lift have them. */
  readonly place: readonly LayerId[];
  readonly sampled: ReadonlySet<string>;
}
export const layersOf = perObject((build: PinnedBuild): Layers => {
  const { layers: lift, frames: sampled } = pointLiftExpectation(build);
  const native = build.manifest.surfaces.find(({ kind }) => kind === 'native')?.layers ?? [];
  return {
    cell: pointSelection(build, true).layers.filter(layer => !lift.includes(layer)),
    place: lift.length ? [...lift, ...AT_PLACE.filter(layer => native.includes(layer))] : [],
    sampled
  };
});

/** Keep the same request while an hour moves from look-ahead to the screen, even across retries. */
export function demandFor(visible: boolean, onPromote: (wake: () => void) => void): RequestDemand {
  const demand: RequestDemand = { priority: visible ? 'foreground' : 'background' };
  if (!visible)
    onPromote(() => {
      demand.priority = 'foreground';
      demand.promote?.();
    });
  return demand;
}

interface Asked extends LatLon {
  readonly frames: readonly string[];
  readonly signal: AbortSignal;
}
/** The frames of the cell at a place. A run without profiles has only values near the ground. */
export async function loadCell(
  api: Pick<ApiClient, 'profile' | 'sample'>,
  build: PinnedBuild,
  asked: Asked & { readonly terrain?: 'model'; readonly priority?: RequestDemand }
): Promise<readonly PointFrame[]> {
  const wanted = { ...asked, layers: layersOf(build).cell };
  const { frames } = await (hasNativeProfiles(build) ? api.profile(build, wanted) : api.sample(build, wanted));
  return frames;
}
/** The values at a place, for the frames that have some. */
export async function loadPlace(
  api: Pick<ApiClient, 'sample'>,
  build: PinnedBuild,
  { frames: all, ...asked }: Asked
): Promise<readonly FrameSample[]> {
  const { place: layers, sampled } = layersOf(build);
  const ids = all.filter(id => sampled.has(id));
  if (!layers.length || !ids.length) return [];
  return (await api.sample(build, { ...asked, layers, frames: ids })).frames;
}
/** The frame of a cell with the values at a place in it. */
export const atPlace = (frame: PointFrame, { layers }: Pick<FrameSample, 'layers'>): PointFrame => ({
  ...frame,
  layers: { ...frame.layers, ...layers }
});
