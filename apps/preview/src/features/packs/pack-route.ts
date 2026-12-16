import { prepareGridGeometry, type Grid } from '@av/contracts/geometry';
import type { projectClientManifest } from '@av/contracts/manifest-client';
import { renderedFrames } from '@av/contracts/publication';
import { routePackHeader, ROUTE_LAYERS, ROUTE_NATIVE_LAYERS, ROUTE_PACK_SIDE, ROUTE_PACKS_MAX, ROUTE_PACKS_MAX_BYTES, routePackCells, routePackDataBytes, routePackDays, routePackNativeCells, routePackSurface, splitRoutePacks } from '@av/contracts/route-pack';
import { selectHostFrame } from '@av/client';
import { lonNear } from '../map/mercator';
import { PackQuotaError, type Pack } from './pack-store';

/** The most route packs one run stores (a pack is at most 1 MiB, and tens of kilobytes over land): days past the limit are left to the network. */
const MAX_ROUTE_PACKS = 240;
/** Steps a box side and a grid cell of route are sampled at to find the grid blocks under them. */
const BOX_STEPS = 8, LINE_STEPS_PER_CELL = 2;
/** Frames this long past still draw: the timeline opens on the current hour. */
const PAST_FRAME_MS = 3_600_000;

/** A route pack the planner reads: the URL it is stored under, its block and day, and its value and flag bytes. */
export interface RoutePackRead { readonly url: string; readonly block: string; readonly day: number; readonly bytes: number }
interface RoutePackPlan { readonly reads: RoutePackRead[]; readonly omitted: string[] }
export type RoutePackPlanner = (root: string, manifest: ReturnType<typeof projectClientManifest>['manifest'], pack: Pick<Pack, 'bounds' | 'line'>, now: number) => RoutePackPlan;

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
  const grid: Grid | undefined = routePackSurface(manifest.surfaces)?.grid;
  if (!grid) return { reads: [], omitted: [] };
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
    if (!sample(grid, geometry, cell, add, pack)) return { reads: [], omitted: [] };
    const reads: RoutePackRead[] = [], omitted: string[] = [], layers = ROUTE_LAYERS.filter(layer => manifest.layers.includes(layer)).length;
    const native = routePackSurface(manifest.surfaces)?.kind === 'fine' ? manifest.surfaces.find(surface => surface.kind === 'native') : undefined;
    const categorical = native ? ROUTE_NATIVE_LAYERS.filter(layer => manifest.layers.includes(layer)).length : 0;
    const bytesPerFrame = new Map([...blocks].map(block => {
      const at = block.split(',').map(Number) as [number, number], [across, down] = routePackCells(grid, at);
      return [block, routePackDataBytes(layers - categorical, 1, across * down) + (native && categorical ? routePackDataBytes(categorical, 1, routePackNativeCells(grid, native.grid, at).length) : 0)];
    }));
    const frames = renderedFrames(manifest), host = selectHostFrame(frames, now), hostIndex = host ? frames.indexOf(host) : -1;
    routePackDays(frames, grid).forEach(([first, count], day) => {
      const hasHost = hostIndex >= first && hostIndex < first + count;
      if (!hasHost && Date.parse(frames[first + count - 1]!.validTime) < now - PAST_FRAME_MS) return;
      if (reads.length + blocks.size > MAX_ROUTE_PACKS) {
        for (const block of blocks) omitted.push(routeBlockKey(block, day));
        return;
      }
      for (const block of blocks) {
        reads.push({ url: `${root}/route-pack?block=${block}&day=${day}&version=2`, block, day, bytes: bytesPerFrame.get(block)! * count });
      }
    });
    return { reads, omitted };
  } catch { return { reads: [], omitted: [] }; }
}

/** Route packs for an area box without a route polyline (used by standalone launch sync). */
export const boxRoutePackUrls: RoutePackPlanner = (root, manifest, pack, now) =>
  planRouteBlocks(root, manifest, pack, now, addBoxBlocks);

/**
 * The route packs the planner reads inside the pack, for each local day of the run that has not ended:
 * the grid blocks along the pack's route, or every block its area touches. Days past `MAX_ROUTE_PACKS`
 * are recorded in `omitted` so the pack is never marked whole without them.
 */
export const routePackUrls: RoutePackPlanner = (root, manifest, pack, now) =>
  planRouteBlocks(root, manifest, pack, now, addLineOrBoxBlocks);

/**
 * Builds the batched route-pack work items that run beside forecast chunks, tracking any
 * omitted or 4xx-missing `block@day` keys so the caller withholds `whole` until repaired.
 */
export function routePackWork(
  cache: Cache,
  root: string,
  buildId: string,
  extras: readonly RoutePackRead[],
  omitted: readonly string[],
  ask: (url: string, lane: AbortSignal) => Promise<Response>
): { items: Array<{ steps: number; run(signal: AbortSignal): Promise<void> }>; missing: Set<string> } {
  const items: Array<{ steps: number; run(signal: AbortSignal): Promise<void> }> = [];
  const missingRoute = new Set<string>(omitted);
  let legacyPacks = false;
  const hasPack = async (url: string) => Boolean(await cache.match(url) || await cache.match(url.replace('&version=2', '')));
  const routeRequest = async (url: string, lane: AbortSignal): Promise<{ response: Response; legacy: boolean }> => {
    if (legacyPacks) return { response: await ask(url.replace('&version=2', ''), lane), legacy: true };
    const response = await ask(url, lane);
    if (response.status !== 400) return { response, legacy: false };
    const problem = await response.clone().json().catch(() => null) as { title?: string; detail?: string } | null;
    if (problem?.title !== 'invalid-query' || !problem.detail?.includes('version')) return { response, legacy: false };
    void response.body?.cancel().catch(() => {});
    legacyPacks = true;
    return { response: await ask(url.replace('&version=2', ''), lane), legacy: true };
  };
  const alone = async (pack: RoutePackRead, lane: AbortSignal) => {
    if (await hasPack(pack.url)) return;
    const { response, legacy } = await routeRequest(pack.url, lane);
    if (response.ok) await cache.put(legacy ? pack.url.replace('&version=2', '') : pack.url, response).catch(quota);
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
        const { response, legacy } = await routeRequest(`${root}/route-packs?blocks=${missing.map(pack => pack.block).join(';')}&day=${missing[0]!.day}&version=2`, lane);
        if (response.ok) {
          const packs = splitRoutePacks(new Uint8Array(await response.arrayBuffer()), missing.length);
          // Each pack is stored under the URL the planner asks for it by: it must be that block's, of this run.
          for (const [index, pack] of missing.entries()) {
            const { buildId: of, block } = routePackHeader(packs[index]!);
            if (of !== buildId || block.join() !== pack.block) throw new Error(`Wrong route pack ${response.url}`);
            await cache.put(legacy ? pack.url.replace('&version=2', '') : pack.url, new Response(packs[index] as Uint8Array<ArrayBuffer>, { headers: { 'content-type': 'application/octet-stream' } })).catch(quota);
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
