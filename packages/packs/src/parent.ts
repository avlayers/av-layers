import { withinGeographicBounds } from '@av/contracts/geometry';
import { apiOriginAliases, latestManifestPath } from '@av/contracts/paths';
import { ForecastClient, hasNativeProfiles, type GeoPoint, type PinnedBuild } from '@av/client';
import { projectClientManifest } from '@av/contracts/manifest-client';
import { parentLayers, parentReading, type ParentReading } from '@av/client/route/parent';
import { buildCache, deviceDecisions, hasPoint, heldBuilds, keptUntil, readPacks, readPoint, withPackStore, type RouteDays } from './store';

export const readWithdrawals = () => withPackStore(deviceDecisions);

/** Held capped route-pack day count when the route's time window falls outside held coverage for `buildId` over `points`, or null. */
export async function heldRouteHorizon(
  buildId: string,
  points: readonly GeoPoint[],
  minMs: number,
  maxMs: number,
  now = Date.now()
): Promise<number | null> {
  if (!globalThis.indexedDB || !points.length) return null;
  return withPackStore(async db => {
    let best: RouteDays | null = null;
    for (const pack of await readPacks(db)) {
      if (pack.line?.length) continue;
      const box = pack.moved && pack.covered ? pack.covered : pack.bounds;
      if (!points.some(p => withinGeographicBounds(p.lat, p.lon, box))) continue;
      const match = pack.builds.find(b => b.buildId === buildId && b.held && keptUntil(b) > now);
      if (!match) continue;
      const d = match.routeDays;
      if (!d || d.held >= d.total) {
        if (points.every(p => withinGeographicBounds(p.lat, p.lon, box))) return null;
        continue;
      }
      if (!best || d.held > best.held || (d.held === best.held && (d.throughMs ?? 0) > (best.throughMs ?? 0))) best = d;
    }
    return best && (!best.held
      || (best.fromMs !== undefined && minMs < best.fromMs)
      || (best.throughMs !== undefined && maxMs > best.throughMs))
      ? best.held
      : null;
  });
}

/** Read exact records of `api` only from the parent's served pack. Keep misses unknown and never fall through to the network. */
export const fromPack = (api: string) => async (child: PinnedBuild, locations: readonly (GeoPoint & { validMs: number })[], readings: ParentReading[], signal: AbortSignal) => {
  const model = child.manifest.source?.forcingModel;
  if (typeof model !== 'string' || !globalThis.indexedDB || !globalThis.caches || signal.aborted) return readings;
  return withPackStore(async db => {
    const run = (await heldBuilds(db)).latest.get(model);
    if (!run?.held) return readings;
    const baseUrl = api.replace(/\/+$/, '');
    const cache = await caches.open(buildCache(run.buildId));
    let latest: Response | undefined;
    for (const url of apiOriginAliases(`${baseUrl}${latestManifestPath(model)}`)) {
      latest = await cache.match(url);
      if (latest?.ok) break;
    }
    if (!latest?.ok || signal.aborted) return readings;
    const { manifest, publication } = projectClientManifest((await latest.json()).manifest);
    if (manifest.model !== model || manifest.buildId !== run.buildId) return readings;
    const expiresAtMs = keptUntil(run);
    const build = { manifest: { ...manifest, expiresAt: new Date(expiresAtMs).toISOString() }, publication, templates: {}, expiresAtMs };
    const route = hasNativeProfiles(build) ? 'profile' : 'sample';
    const layers = parentLayers.filter(layer => manifest.layers.includes(layer));
    const frames = new Map(manifest.frames.map(f => [Date.parse(f.validTime), f.id]));
    const client = new ForecastClient({ baseUrl, fetchImpl: async input => {
      const q = new URL(String(input)).searchParams;
      const body = await readPoint(db, run.buildId, route, { lat: Number(q.get('lat')), lon: Number(q.get('lon')) }, [q.get('frame')!], layers);
      return new Response(body, { status: body ? 200 : 404, headers: { 'content-type': 'application/json' } });
    } });
    for (const [index, { lat, lon, validMs }] of locations.entries()) {
      if (signal.aborted || build.expiresAtMs <= Date.now()) break;
      const reading = readings[index], frame = frames.get(validMs);
      if (!reading || reading.assessment || !frame || validMs > run.throughMs) continue;
      if (!await hasPoint(db, run.buildId, { lat, lon })) continue;
      const sample = await client[route](build, { lat, lon, frames: [frame], layers, signal, priority: 'background' }).catch(() => null);
      const hit = sample?.frames[0];
      if (hit && !signal.aborted) readings[index] = parentReading(reading, build, hit);
    }
    return readings;
  });
};
