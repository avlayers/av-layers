import type { GeoPoint, PinnedBuild } from '@av/client';
import { MAX_SAMPLE_POINTS } from '@av/contracts/point-products';
import { parentLookup, type ParentReading, type ParentRequest } from '../point/parent-forecast';

interface Point extends GeoPoint { indices: number[] }

/** Batch route locations by pinned parent and exact hour, preserving the order of the profile. */
export async function readParent(api: ParentRequest['api'], child: PinnedBuild, locations: readonly (GeoPoint & { validMs: number })[], signal: AbortSignal, invalidate?: (next: ParentReading[]) => void) {
  const parent = await parentLookup(api, child, signal);
  if (!parent) return [];
  const checks = locations.map(parent.lookup), readings = checks.map(c => c.reading);
  if (globalThis.navigator?.onLine === false && readings.some(r => !r.assessment)) {
    const saved = await import('../packs/held-parent').then(m => m.fromPack(child, locations, readings, signal)).catch(() => readings);
    return parent.finish(saved, invalidate);
  }
  const groups = new Map<string, Map<string, Point>>();
  for (const [index, { build, request }] of checks.entries()) {
    if (!build) continue;
    const { lat, lon } = locations[index]!;
    const group = build.manifest.buildId + '/' + request.frames[0];
    const points = groups.get(group) ?? new Map<string, Point>();
    const key = lat + ',' + lon;
    const point = points.get(key) ?? { lat, lon, indices: [] };
    point.indices.push(index);
    points.set(key, point);
    groups.set(group, points);
  }
  for (const points of groups.values()) {
    const list = [...points.values()];
    const { build, request } = checks[list[0]!.indices[0]!]!;
    if (!build || !api.samples) continue;
    const limit = Math.min(MAX_SAMPLE_POINTS, Math.floor(build.manifest.descriptors.maxSampleValues / request.layers.length));
    if (limit < 1) continue;
    for (let i = 0; i < list.length; i += limit) {
      signal.throwIfAborted();
      if (parent.withdrawn(build.manifest.buildId)) break;
      const page = list.slice(i, i + limit);
      try {
        const result = await api.samples(build, { ...request, points: page });
        for (const { index, sample } of result.points) {
          const indices = page[index]!.indices;
          const reading = checks[indices[0]!]!.accept!(sample.frames[0]);
          for (const at of indices) readings[at] = reading;
        }
      } catch { signal.throwIfAborted(); }
    }
  }
  return parent.finish(readings, invalidate);
}
