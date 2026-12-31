import { MAX_SAMPLE_POINTS, type MultiPointSampleResponse } from '@av/contracts/point-products';
import type { ApiClient, MultiPointSampleRequest } from './client-api.ts';
import type { PinnedBuild } from './client-types.ts';

/** Points one `samples` request may carry for `layers` x `frames` under the build's value limit. */
export function samplePageSize(build: PinnedBuild, layers: number, frames: number): number {
  return Math.max(1, Math.min(MAX_SAMPLE_POINTS, Math.floor(build.manifest.descriptors.maxSampleValues / Math.max(1, layers * frames))));
}

/**
 * `samples` for any number of points: the points split evenly into the fewest requests the limits allow, sent together.
 * The answer lists every point in request order, each with its index in `request.points`. One failed request aborts the others and rejects.
 */
export async function samplesInPages(api: Pick<ApiClient, 'samples'>, build: PinnedBuild, request: MultiPointSampleRequest & Required<Pick<MultiPointSampleRequest, 'layers'>> & { readonly frames: readonly string[] }): Promise<MultiPointSampleResponse['points']> {
  const { points } = request, limit = samplePageSize(build, request.layers.length, request.frames.length);
  const pages = Math.ceil(points.length / limit), size = Math.ceil(points.length / pages);
  if (pages <= 1) return (await api.samples(build, request)).points;
  const pageController = new AbortController(), stop = () => pageController.abort(request.signal?.reason);
  request.signal?.addEventListener('abort', stop, { once: true });
  if (request.signal?.aborted) stop();
  try {
    const answers = await Promise.all(Array.from({ length: pages }, (_, page) => {
      const offset = page * size;
      return api.samples(build, { ...request, points: points.slice(offset, offset + size), signal: pageController.signal })
        .then(answer => answer.points.map(point => ({ ...point, index: point.index + offset })),
          error => { pageController.abort(error); throw error; });
    }));
    return answers.flat();
  } finally { request.signal?.removeEventListener('abort', stop); }
}
