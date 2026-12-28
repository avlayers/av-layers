import { prepareGridGeometry, type Grid } from '@av/contracts/geometry';
import type { projectClientManifest } from '@av/contracts/manifest-client';
import { legacyRoutePackUrls, routePackPath } from '@av/contracts/paths';
import { renderedFrames } from '@av/contracts/publication';
import { routePackHeader, ROUTE_LAYERS, ROUTE_NATIVE_LAYERS, ROUTE_PACK_SIDE, ROUTE_PACKS_MAX, ROUTE_PACKS_MAX_BYTES, routePackCells, routePackDataBytes, routePackDays, routePackNativeCells, routePackSurface, splitRoutePacks } from '@av/contracts/route-pack';
import { selectHostFrame } from '@av/client';
import { lonNear } from '../map/mercator';
import { keptUntil, PackQuotaError, type Pack, type PackBuild, type RouteDays } from './pack-store';

/**
 * The most route packs and compressed stored bytes one run holds (covering every 150 km box across
 * live models while capping larger high-resolution boxes to the earliest flying days that fit).
 */
const MAX_ROUTE_PACKS = 512;
const MAX_ROUTE_BYTES = 32 * 1024 * 1024;
/** Measured deflate-raw stored ratio across live models (#1663: 0.235–0.376). */
export const ROUTE_STORED_RATIO = 0.32;
/** An active Day 0 with at most this many remaining hours before 03:00 local is an overnight stub. */
const OVERNIGHT_STUB_FRAMES = 9;
/** Steps a box side and a grid cell of route are sampled at to find the grid blocks under them. */
const BOX_STEPS = 8, LINE_STEPS_PER_CELL = 2;
/** Frames this long past still draw: the timeline opens on the current hour. */
const PAST_FRAME_MS = 3_600_000;

/** A route pack the planner reads: the URL it is stored under, its block and day, and its value and flag bytes. */
export interface RoutePackRead { readonly url: string; readonly block: string; readonly day: number; readonly bytes: number }
interface RoutePackPlan {
  readonly reads: RoutePackRead[];
  readonly routeDays?: RouteDays;
}
export type RoutePackPlanner = (root: string, manifest: ReturnType<typeof projectClientManifest>['manifest'], pack: Pick<Pack, 'bounds' | 'line'>, now: number) => RoutePackPlan;

/** Tightest capped route-pack day horizon across `builds`, or undefined when every build holds its full horizon. */
export function summarizeRouteDays(builds: Iterable<Pick<PackBuild, 'routeDays'>>): RouteDays | undefined {
  let tightest: RouteDays | undefined;
  for (const { routeDays: d } of builds) {
    if (!d || d.held >= d.total) continue;
    if (
      !tightest
      || d.held < tightest.held
      || (d.held === tightest.held && (d.throughMs ?? Infinity) < (tightest.throughMs ?? Infinity))
      || (d.held === tightest.held && (d.throughMs ?? Infinity) === (tightest.throughMs ?? Infinity) && d.total > tightest.total)
    ) tightest = d;
  }
  return tightest;
}

/** Capped route-pack day horizon across a pack's live held runs, or undefined when full horizon is held. */
export function packRouteDays(pack: Pick<Pack, 'builds'>, now: number, served?: ReadonlyMap<string, string>): RouteDays | undefined {
  const byModel = new Map<string, PackBuild>();
  for (const b of pack.builds) {
    if (!b.held || keptUntil(b) <= now) continue;
    const prev = byModel.get(b.model), want = served?.get(b.model);
    if (!prev || b.buildId === want || prev.buildId !== want) byModel.set(b.model, b);
  }
  return summarizeRouteDays(byModel.values());
}

const routeBlockKey = (block: string, day: number): string => `${block}@${day}`;
const quota = (error: unknown): never => { throw error instanceof DOMException && error.name === 'QuotaExceededError' ? new PackQuotaError('Storage is full') : error; };

type BlockAdder = (grid: Grid, geometry: ReturnType<typeof prepareGridGeometry>, cell: (lat: number, lon: number) => [number, number] | null, add: (x0: number, x1: number, y0: number, y1: number) => void, pack: Pick<Pack, 'bounds' | 'line'>) => boolean;

function addBoxBlocks(grid: Grid, _geometry: ReturnType<typeof prepareGridGeometry>, cell: (lat: number, lon: number) => [number, number] | null, add: (x0: number, x1: number, y0: number, y1: number) => void, pack: Pick<Pack, 'bounds'>): boolean {
  const [west, south, east, north] = pack.bounds;
  const span = west <= east ? east - west : east + 360 - west;
  const cells: Array<[number, number]> = [];
  for (let i = 0; i <= BOX_STEPS; i++) for (let j = 0; j <= BOX_STEPS; j++) {
    const at = cell(south + (north - south) * j / BOX_STEPS, lonNear(west + span * i / BOX_STEPS, 0));
    if (at) cells.push(at);
  }
  if (!cells.length) return false;
  const xs = cells.map(at => at[0]), ys = cells.map(at => at[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  if (span <= 180 && grid.wrapLongitude && maxX - minX > grid.width / 2) {
    add(0, Math.max(...xs.filter(x => x < grid.width / 2)), minY, maxY);
    add(Math.min(...xs.filter(x => x >= grid.width / 2)), grid.width - 1, minY, maxY);
  } else {
    add(minX, maxX, minY, maxY);
  }
  return true;
}

function addLineOrBoxBlocks(grid: Grid, geometry: ReturnType<typeof prepareGridGeometry>, cell: (lat: number, lon: number) => [number, number] | null, add: (x0: number, x1: number, y0: number, y1: number) => void, pack: Pick<Pack, 'bounds' | 'line'>): boolean {
  if (!pack.line?.length) return addBoxBlocks(grid, geometry, cell, add, pack);
  pack.line.forEach((from, index) => {
    const to = pack.line![index + 1] ?? from, start = geometry.geographicToGrid(from.lat, from.lon), end = geometry.geographicToGrid(to.lat, to.lon);
    // Across the seam of a grid that wraps, the columns between the two ends are the few the short way, not the grid's width.
    const across = start && end ? (grid.wrapLongitude ? ((end.x - start.x + 1.5 * grid.width) % grid.width) - grid.width / 2 : end.x - start.x) : 0;
    const steps = start && end ? Math.max(1, Math.ceil(Math.hypot(across, end.y - start.y) * LINE_STEPS_PER_CELL) || 1) : 1;
    // The rectangle between consecutive samples: a leg that passes a block corner reads the block diagonal to both.
    // A leg across 180° goes the short way.
    let last: [number, number] | null = null;
    const east = lonNear(to.lon - from.lon, 0);
    for (let step = 0; step <= steps; step++) {
      const at = cell(from.lat + (to.lat - from.lat) * step / steps, from.lon + east * step / steps);
      if (last && at && Math.abs(at[0] - last[0]) > grid.width / 2) {
        // Either side of the seam: the rows between the two samples, up to the last column and from the first.
        const y0 = Math.min(at[1], last[1]), y1 = Math.max(at[1], last[1]);
        add(Math.max(at[0], last[0]), grid.width - 1, y0, y1); add(0, Math.min(at[0], last[0]), y0, y1);
        last = null;
      }
      if (at) add(Math.min(at[0], last?.[0] ?? at[0]), Math.max(at[0], last?.[0] ?? at[0]), Math.min(at[1], last?.[1] ?? at[1]), Math.max(at[1], last?.[1] ?? at[1]));
      last = at;
    }
  });
  return true;
}

function planRouteBlocks(root: string, manifest: ReturnType<typeof projectClientManifest>['manifest'], pack: Pick<Pack, 'bounds' | 'line'>, now: number, sample: BlockAdder): RoutePackPlan {
  const empty: RoutePackPlan = { reads: [] };
  const grid: Grid | undefined = routePackSurface(manifest.surfaces)?.grid;
  if (!grid) return empty;
  try {
    const geometry = prepareGridGeometry(grid), columns = Math.ceil(grid.width / ROUTE_PACK_SIDE), rows = Math.ceil(grid.height / ROUTE_PACK_SIDE);
    const blocks = new Set<string>();
    /** The blocks of the four cells around a point: the planner interpolates between them. */
    const cell = (lat: number, lon: number): [number, number] | null => {
      const at = geometry.geographicToGrid(lat, lon);
      if (!at) return null; // Off the projection.
      const x = grid.wrapLongitude ? ((at.x % grid.width) + grid.width) % grid.width : at.x;
      return Number.isFinite(x) && Number.isFinite(at.y) ? [x, at.y] : null;
    };
    const add = (x0: number, x1: number, y0: number, y1: number) => {
      const block = (value: number, count: number) => Math.max(0, Math.min(count - 1, Math.floor(value / ROUTE_PACK_SIDE)));
      for (let y = block(y0, rows); y <= block(y1 + 1, rows); y++) for (let x = block(x0, columns); x <= block(x1 + 1, columns); x++) blocks.add(`${x},${y}`);
      // On a grid that wraps, the cell east of the last column is the first: the planner reads it.
      if (grid.wrapLongitude && x1 + 1 >= grid.width) for (let y = block(y0, rows); y <= block(y1 + 1, rows); y++) blocks.add(`0,${y}`);
    };
    if (!sample(grid, geometry, cell, add, pack)) return empty;
    const reads: RoutePackRead[] = [], layers = ROUTE_LAYERS.filter(layer => manifest.layers.includes(layer)).length;
    const native = routePackSurface(manifest.surfaces)?.kind === 'fine' ? manifest.surfaces.find(surface => surface.kind === 'native') : undefined;
    const categorical = native ? ROUTE_NATIVE_LAYERS.filter(layer => manifest.layers.includes(layer)).length : 0;
    const bytesPerFrame = new Map([...blocks].map(block => {
      const at = block.split(',').map(Number) as [number, number], [across, down] = routePackCells(grid, at);
      return [block, routePackDataBytes(layers - categorical, 1, across * down) + (native && categorical ? routePackDataBytes(categorical, 1, routePackNativeCells(grid, native.grid, at).length) : 0)];
    }));
    let blockBytes = 0;
    for (const n of bytesPerFrame.values()) blockBytes += n;
    const frames = renderedFrames(manifest), host = selectHostFrame(frames, now), hostIndex = host ? frames.indexOf(host) : -1;
    const active: Array<{ day: number; count: number; remaining: number; firstMs: number; lastMs: number; storedBytes: number }> = [];
    routePackDays(frames, grid).forEach(([first, count], day) => {
      const hasHost = hostIndex >= first && hostIndex < first + count;
      const lastMs = Date.parse(frames[first + count - 1]!.validTime);
      if (!hasHost && lastMs < now - PAST_FRAME_MS) return;
      let remaining = 0;
      for (let i = first; i < first + count; i++) if (Date.parse(frames[i]!.validTime) >= now - PAST_FRAME_MS) remaining++;
      active.push({ day, count, remaining, firstMs: Date.parse(frames[first]!.validTime), lastMs, storedBytes: blockBytes * count * ROUTE_STORED_RATIO });
    });
    // Skip an overnight stub (e.g. 18Z/00Z before 03:00 local) when keeping it would crowd out tomorrow's full flying day.
    const skipStub = !pack.line?.length && active.length >= 2 && active[0]!.remaining <= OVERNIGHT_STUB_FRAMES
      && (blocks.size * 2 > MAX_ROUTE_PACKS || active[0]!.storedBytes + active[1]!.storedBytes > MAX_ROUTE_BYTES)
      && blocks.size <= MAX_ROUTE_PACKS && active[1]!.storedBytes <= MAX_ROUTE_BYTES;
    const start = skipStub ? 1 : 0;
    let storedBytes = 0, daysHeld = 0, fromMs: number | undefined, throughMs: number | undefined;
    for (let i = start; i < active.length; i++) {
      const entry = active[i]!;
      if (reads.length + blocks.size > MAX_ROUTE_PACKS || storedBytes + entry.storedBytes > MAX_ROUTE_BYTES) break;
      storedBytes += entry.storedBytes;
      daysHeld++;
      if (skipStub && fromMs === undefined) fromMs = entry.firstMs;
      throughMs = entry.lastMs;
      for (const block of blocks) {
        reads.push({ url: routePackPath(root, block, entry.day), block, day: entry.day, bytes: bytesPerFrame.get(block)! * entry.count });
      }
    }
    const routeDays: RouteDays | undefined = daysHeld < active.length
      ? { held: daysHeld, total: active.length, ...(fromMs !== undefined ? { fromMs } : {}), ...(throughMs !== undefined ? { throughMs } : {}) }
      : undefined;
    return { reads, ...(routeDays ? { routeDays } : {}) };
  } catch { return empty; }
}

/** Route packs for an area box without a route polyline (used by standalone launch sync). */
export const boxRoutePackUrls: RoutePackPlanner = (root, manifest, pack, now) =>
  planRouteBlocks(root, manifest, pack, now, addBoxBlocks);

/**
 * The route packs the planner reads inside the pack, for each local day of the run that has not ended:
 * the grid blocks along the pack's route, or every block its area touches, up to `MAX_ROUTE_PACKS`
 * and `MAX_ROUTE_BYTES`. Days past the cap are counted in `daysHeld < daysTotal`.
 */
export const routePackUrls: RoutePackPlanner = (root, manifest, pack, now) =>
  planRouteBlocks(root, manifest, pack, now, addLineOrBoxBlocks);

/** Stores a route pack deflated in Cache Storage when supported; the worker inflates `x-av-enc: deflate-raw`. */
async function storeRoutePack(cache: Cache, url: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
  const response = typeof CompressionStream === 'function'
    ? new Response(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer(), {
        headers: { 'content-type': 'application/octet-stream', 'x-av-enc': 'deflate-raw' }
      })
    : new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } });
  await cache.put(url, response).catch(quota);
}

/**
 * Builds the batched route-pack work items that run beside forecast chunks, tracking any
 * 4xx-missing `block@day` keys so the caller withholds `whole` until repaired.
 */
export function routePackWork(
  cache: Cache,
  root: string,
  buildId: string,
  extras: readonly RoutePackRead[],
  ask: (url: string, lane: AbortSignal) => Promise<Response>
): { items: Array<{ steps: number; run(signal: AbortSignal): Promise<void> }>; missing: Set<string> } {
  const items: Array<{ steps: number; run(signal: AbortSignal): Promise<void> }> = [];
  const missingRoute = new Set<string>();
  let legacyPacks = false;
  const legacyKey = (url: string) => legacyRoutePackUrls(url)[0] ?? url;
  const hasPack = async (url: string) => {
    if (await cache.match(url)) return true;
    for (const legacy of legacyRoutePackUrls(url)) if (await cache.match(legacy)) return true;
    return false;
  };
  const routeRequest = async (url: string, legacyUrl: string, lane: AbortSignal): Promise<{ response: Response; legacy: boolean }> => {
    if (legacyPacks) return { response: await ask(legacyUrl, lane), legacy: true };
    const response = await ask(url, lane);
    if (response.status !== 400) return { response, legacy: false };
    const problem = await response.clone().json().catch(() => null) as { title?: string; detail?: string } | null;
    if (problem?.title !== 'invalid-query' || !problem.detail?.includes('version')) return { response, legacy: false };
    void response.body?.cancel().catch(() => {});
    legacyPacks = true;
    return { response: await ask(legacyUrl, lane), legacy: true };
  };
  const alone = async (pack: RoutePackRead, lane: AbortSignal) => {
    if (await hasPack(pack.url)) return;
    const { response, legacy } = await routeRequest(pack.url, legacyKey(pack.url), lane);
    if (response.ok) await storeRoutePack(cache, legacy ? legacyKey(pack.url) : pack.url, new Uint8Array(await response.arrayBuffer()));
    else if (response.status >= 500 || response.status === 429) throw new Error(`${response.status} ${pack.url}`);
    else {
      void response.body?.cancel().catch(() => {});
      missingRoute.add(routeBlockKey(pack.block, pack.day));
    }
  };
  let together = true;
  for (let from = 0; from < extras.length;) {
    let to = from, bytes = 0;
    while (to < extras.length && to - from < ROUTE_PACKS_MAX && extras[to]!.day === extras[from]!.day && (to === from || bytes + extras[to]!.bytes <= ROUTE_PACKS_MAX_BYTES)) bytes += extras[to++]!.bytes;
    const group = extras.slice(from, to);
    from = to;
    items.push({ steps: group.length, run: async lane => {
      const missing: RoutePackRead[] = [];
      for (const pack of group) if (!await hasPack(pack.url)) missing.push(pack);
      if (missing.length > 1 && together) {
        const batch = `${root}/route-packs?blocks=${missing.map(pack => pack.block).join(';')}&day=${missing[0]!.day}`;
        const { response, legacy } = await routeRequest(`${batch}&version=2`, batch, lane);
        if (response.ok) {
          const packs = splitRoutePacks(new Uint8Array(await response.arrayBuffer()), missing.length);
          // Each pack is stored under the URL the planner asks for it by: it must be that block's, of this run.
          for (const [index, pack] of missing.entries()) {
            const { buildId: of, block } = routePackHeader(packs[index]!);
            if (of !== buildId || block.join() !== pack.block) throw new Error(`Wrong route pack ${response.url}`);
            await storeRoutePack(cache, legacy ? legacyKey(pack.url) : pack.url, packs[index] as Uint8Array<ArrayBuffer>);
          }
          return;
        }
        void response.body?.cancel().catch(() => {});
        // An API without the route, or one that will not take these together: one pack a request from here on. A busy
        // one says nothing of the route: these packs are asked for alone, each with its own tries.
        if (response.status < 500 && response.status !== 429) together = false;
      }
      for (const pack of missing) await alone(pack, lane);
    } });
  }
  return { items, missing: missingRoute };
}
