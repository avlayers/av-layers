import { withinGeographicBounds } from '@av/contracts/geometry';
import { latestManifestPath } from '@av/contracts/paths';
import { ForecastClient, hasNativeProfiles, type GeoPoint, type PinnedBuild } from '@av/client';
import { projectClientManifest } from '@av/contracts/manifest-client';
import { apiBaseUrl } from '../../app/services';
import { parentLayers, parentReading, type ParentReading } from '@av/client/route/parent';
import { buildCache, deviceDecisions, hasPoint, heldBuilds, keptUntil, openPackStore, readPacks, readPoint, type RouteDays } from './pack-store';

export async function readWithdrawals() {
  const db = await openPackStore();
  try { return await deviceDecisions(db); }
  finally { db.close(); }
}

/** Held capped route-pack day count when the route's time window falls outside held coverage for `buildId` over `points`, or null. */
export async function heldRouteHorizon(
  buildId: string,
  points: readonly GeoPoint[],
  minMs: number,
  maxMs: number,
  now = Date.now()
): Promise<number | null> {
  if (!globalThis.indexedDB || !points.length) return null;
  const db = await openPackStore();
  try {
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
  } finally { db.close(); }
}

/** Read exact records only from the parent's served pack. Keep misses unknown and never fall through to the network. */
export async function fromPack(child: PinnedBuild, locations: readonly (GeoPoint & { validMs: number })[], readings: ParentReading[], signal: AbortSignal) {
  const model = child.manifest.source?.forcingModel;
  if (typeof model !== 'string' || !globalThis.indexedDB || !globalThis.caches || signal.aborted) return readings;
  const db = await openPackStore();
  try {
    const run = (await heldBuilds(db)).latest.get(model);
    if (!run?.held) return readings;
    const baseUrl = apiBaseUrl.replace(/\/+$/, '');
    const cache = await caches.open(buildCache(run.buildId));
    const latest = await cache.match(`${baseUrl}${latestManifestPath(model)}`);
    if (!latest?.ok || signal.aborted) return readings;
    const { manifest, publication } = projectClientManifest((await latest.json()).manifest);
    if (manifest.model !== model || manifest.buildId !== run.buildId) return readings;
    const expiresAtMs = keptUntil(run);
    const build = { manifest: { ...manifest, expiresAt: new Date(expiresAtMs).toISOString() }, publication, templates: {}, expiresAtMs };
    const route = hasNativeProfiles(build) ? 'profile' : 'sample';
    const layers = parentLayers.filter(layer => manifest.layers.includes(layer));
    const frames = new Map(manifest.frames.map(f => [Date.parse(f.validTime), f.id]));
    const api = new ForecastClient({ baseUrl, fetchImpl: async input => {
      const q = new URL(String(input)).searchParams;
      const body = await readPoint(db, run.buildId, route, { lat: Number(q.get('lat')), lon: Number(q.get('lon')) }, [q.get('frame')!], layers);
      return new Response(body, { status: body ? 200 : 404, headers: { 'content-type': 'application/json' } });
    } });
    for (const [index, { lat, lon, validMs }] of locations.entries()) {
      if (signal.aborted || build.expiresAtMs <= Date.now()) break;
      const reading = readings[index], frame = frames.get(validMs);
      if (!reading || reading.assessment || !frame || validMs > run.throughMs) continue;
      if (!await hasPoint(db, run.buildId, { lat, lon })) continue;
      const sample = await api[route](build, { lat, lon, frames: [frame], layers, signal, priority: 'background' }).catch(() => null);
      const hit = sample?.frames[0];
      if (hit && !signal.aborted) readings[index] = parentReading(reading, build, hit);
    }
    return readings;
  } finally { db.close(); }
}
