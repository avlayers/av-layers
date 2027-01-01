import { latestManifestPath } from '@av/contracts/paths';
import { distanceM } from '@av/contracts/geometry';
import { launchPack } from './ids';
import { buildCache, hasPoint, heldPointKeys, keptUntil, matchApiCache, packWhole, withdrawn, withPackStore, pointKey, readPacks, servedBuilds, type ListedPack, type PointIndex, type Pack, type PackBuild, type PackPoint, type PackStore } from './store';

export const MAX_EXTRA_POINTS = 12;

const runsOf = (pack: Pack, served: ReadonlyMap<string, string>, now: number) =>
  pack.builds.filter(build => build.held && keptUntil(build) > now && served.get(build.model) === build.buildId);

export const servedRuns = (pack: Pack, packs: readonly Pack[], now: number) => runsOf(pack, servedBuilds(packs, now), now);

export type { ListedPack } from './store';

export function heldWindgrams(pack: ListedPack, now: number, served: ReadonlyMap<string, string>): number {
  const count = pack.points?.length ?? 0;
  if (!pack.pointGaps) return count;
  const runs = runsOf(pack, served, now);
  if (!runs.length) return 0;
  if (!pack.pointGaps.size) return count;
  return count - new Set(runs.flatMap(run => pack.pointGaps?.get(run.buildId) ?? [])).size;
}

/** Read only completion keys, once per live build when the list changes. Expiry needs no more reads. */
export async function withPointCoverage(points: PointIndex, packs: readonly Pack[], now: number): Promise<readonly ListedPack[]> {
  const live = (run: PackBuild) => run.held && keptUntil(run) > now;
  const runs = new Set(packs.flatMap(pack => pack.points?.length ? pack.builds.filter(live).map(run => run.buildId) : []));
  const held = new Map(await Promise.all([...runs].map(async id => [id, await heldPointKeys(points, id)] as const)));
  return packs.map(pack => {
    if (!pack.points?.length) return pack;
    const keys = pack.points.map(pointKey), pointGaps = new Map<string, string[]>();
    for (const { buildId } of pack.builds.filter(live)) {
      const missing = keys.filter(key => !held.get(buildId)?.has(key));
      if (missing.length) pointGaps.set(buildId, missing);
    }
    return { ...pack, pointGaps };
  });
}

// A point retry can finish a checked transfer. Never promote an unfinished download or rewrite another tab's plan.
export async function finishPointRepair(db: PackStore, pack: Pack, airspaceTag: string, now: number, signal: AbortSignal) {
  if (!pack.pointTopUp && !pack.builds.some(run => run.held && keptUntil(run) > now && run.missing?.points?.length)) return;
  const tx = db.transaction(['packs', 'meta', 'points'], 'readwrite'), store = tx.objectStore('packs');
  const [current, blocked, [listed]] = await Promise.all([
    store.get(pack.id), tx.objectStore('meta').get('withdrawn').then(withdrawn),
    withPointCoverage(tx.objectStore('points'), [pack], now)
  ]);
  if (signal.aborted || !listed?.pointGaps || JSON.stringify(current) !== JSON.stringify(pack)
    || pack.builds.some(run => blocked.has(run.buildId))) return;
  const gaps = listed.pointGaps;
  const builds = pack.builds.map(run => {
    if (!run.held || keptUntil(run) <= now || !run.missing?.points?.length) return run;
    const { missing: { points: _points, ...rest }, ...held } = run, points = gaps.get(run.buildId);
    if (points) return { ...held, missing: { ...rest, points } };
    return Object.keys(rest).length ? { ...held, missing: rest } : held;
  });
  const checked = pack.checkedAt;
  const complete = pack.map && !pack.moved && checked !== undefined
    && builds.every(run => run.held && keptUntil(run) > now && (run.heldAt ?? 0) <= checked)
    && packWhole({ ...listed, builds, whole: true }, airspaceTag, now);
  await store.put({ ...pack, builds, ...(complete ? { whole: true, pointTopUp: undefined } : {}) });
  await tx.done;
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
