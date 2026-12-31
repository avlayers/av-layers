import { latestManifestPath } from '@av/contracts/paths';
import { distanceM } from '@av/contracts/geometry';
import { launchPack } from './ids';
import { buildCache, hasPoint, keptUntil, matchApiCache, withPackStore, pointKey, readPacks, servedBuilds, type Pack, type PackBuild, type PackPoint, type PackStore } from './store';

export const MAX_EXTRA_POINTS = 12;

export function servedRuns(pack: Pack, packs: readonly Pack[], now: number) {
  const served = servedBuilds(packs, now);
  return pack.builds.filter(build => build.held && keptUntil(build) > now && served.get(build.model) === build.buildId);
}

export async function heldFrames(storage: CacheStorage, api: string, build: PackBuild) {
  const cache = await storage.open(buildCache(build.buildId));
  const latest = await matchApiCache(cache, `${api.replace(/\/+$/, '')}${latestManifestPath(build.model)}`);
  const body = await latest?.json() as { manifest: { frames: { id: string; validTime: string }[] } } | undefined;
  return body?.manifest.frames ?? [];
}

export async function inventory(pack: Pack, packs: readonly Pack[], valid: string | null, now: number, api: string) {
  return withPackStore(async db => {
    const instant = valid ? Date.parse(valid) : null;
    const runs = await Promise.all(servedRuns(pack, packs, now).map(async build => {
      const frames = await heldFrames(caches, api, build);
      const frame = frames.find(item => Date.parse(item.validTime) === instant)?.id;
      return { ...build, frame };
    }));
    return await Promise.all((pack.points ?? []).map(async point => ({
      point,
      models: await Promise.all(runs.map(async build => {
        const status = await pointStatus(db, build.buildId, point, build.frame ?? null);
        return { ...build, status };
      }))
    })));
  });
}

/** Ready needs the `done` mark, written only once every requested row is stored, and this hour's profile; null where the model has no frame at this hour. */
async function pointStatus(db: PackStore, build: string, at: PackPoint, frame: string | null) {
  const key = pointKey(at);
  const [done, sample, profile] = await Promise.all([
    hasPoint(db, build, at),
    db.getKey('points', [build, 'sample', key, frame ?? '']),
    db.getKey('points', [build, 'profile', key, frame ?? ''])
  ]);
  if (done && !frame) return null;
  if (done && profile) return 'Ready';
  return done || sample || profile ? 'Partial' : 'Queued';
}

/** Offer the nearest complete profile for the exact model, run and hour on the map. */
export async function nearestHeld(at: PackPoint, model: string, buildId: string, frame: string, now: number) {
  return withPackStore(async db => {
    const packs = await readPacks(db);
    if (servedBuilds(packs, now).get(model) !== buildId) return null;
    const unique = new Map<string, PackPoint>();
    for (const pack of packs) {
      if (!pack.builds.some(run => run.buildId === buildId && run.held && keptUntil(run) > now)) continue;
      for (const point of pack.points ?? []) unique.set(pointKey(point), point);
    }
    unique.delete(pointKey(at));
    const candidates = [...unique.values()].map(point => ({ point, metres: distanceM(point, at) }));
    for (const item of candidates.sort((a, b) => a.metres - b.metres)) {
      if (await pointStatus(db, buildId, item.point, frame) === 'Ready') return { ...item, name: packs.find(pack => pack.id === launchPack(item.point))?.name ?? pointKey(item.point) };
    }
    return null;
  });
}
