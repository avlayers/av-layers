/** Airspace over a view, out of the tiles the site ships. */
import type { Pos, Relief } from '@av/pilot';
import type { Airspace, Box } from '../../feed.ts';
import { blank, LOADING, ready, unserved, type Reading } from '../../reading.ts';
import type { Asks } from '../asks.ts';
import { partsOf, SIDE, ZOOM, type Part } from './tile.ts';

export type AirspaceOver = (view: Box) => Reading<readonly Airspace[]>;
interface AirspaceOptions {
  readonly asks: Asks;
  readonly base: string;
  /** The release of airspace this build was deployed with, empty for none. */
  readonly release: string;
  readonly fetchImpl: typeof fetch;
  readonly relief: (view: Box, cell: number) => Reading<Relief>;
}
/** Tiles around the world. */
const ACROSS = 2 ** ZOOM;
/** A view over more tiles than this is too wide for airspace. */
const MOST_TILES = 9;
const KEPT_TILES = 24;
const KEPT_LISTS = 12;
/** Metres between the heights that say how high the ground under an airspace is, and what stands in while they do not load. */
const GROUND_CELL = 1200;
const GROUND_UNKNOWN = 4000;

interface Tiles {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}
const tilesUnder = ([x0, y0, x1, y1]: Box): Tiles => ({
  x0: Math.floor(x0 / SIDE),
  y0: Math.max(0, Math.floor(y0 / SIDE)),
  x1: Math.floor(x1 / SIDE),
  y1: Math.min(ACROSS - 1, Math.floor(y1 / SIDE))
});

/** Pieces of one airspace from several tiles become one again. A ceiling over the ground counts from the highest ground under it. */
function joined(parts: readonly Part[], ground: Relief | null): Airspace[] {
  const highest = (rings: readonly (readonly Pos[])[]): number =>
    ground ? rings.flat().reduce((most, at) => Math.max(most, ground.at(...at) ?? 0), 0) : GROUND_UNKNOWN;
  const whole = new Map<string, Part[]>();
  for (const part of parts) whole.set(part.id, [...(whole.get(part.id) ?? []), part]);
  return [...whole.values()].map((pieces): Airspace => {
    const { name, kind, cls, low, top } = pieces[0]!;
    const rings = pieces.flatMap(piece => piece.rings);
    return {
      name,
      kind,
      cls,
      low,
      high: top.metres + (top.ground ? highest(rings) : 0),
      rings,
      edges: pieces.flatMap(piece => piece.edges),
      hours: unserved('airspace-hours')
    };
  });
}

export function createAirspace({ asks, base, release, fetchImpl, relief }: AirspaceOptions): AirspaceOver {
  const load = async (file: string, signal: AbortSignal): Promise<Response> => {
    const answer = await fetchImpl(`${base}/airspace/${release}/${file}`, { signal });
    if (!answer.ok) throw new Error(`airspace ${answer.status}`);
    return answer;
  };
  /** Tiles that have airspace at all. */
  const filled = () =>
    asks.ask<ReadonlySet<number>>(
      'airspaces',
      '',
      async signal => new Set((await (await load('tiles.json', signal)).json()) as number[])
    );
  const tile = (x: number, y: number) =>
    asks.ask<readonly Part[]>(
      'airspace',
      `${x},${y}`,
      async signal => partsOf(await (await load(`${ZOOM}/${x}/${y}.pbf`, signal)).arrayBuffer(), x, y),
      { most: KEPT_TILES }
    );
  const lists = new Map<string, readonly Airspace[]>();
  return view => {
    /* a build without a release knows nothing about airspace, and says so instead of showing an empty sky */
    if (!release) return blank('failed');
    const known = filled();
    if (known.state !== 'ready') return known;
    const { x0, y0, x1, y1 } = tilesUnder(view);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > MOST_TILES) return ready([]);
    const parts: Part[] = [];
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) {
        const column = ((x % ACROSS) + ACROSS) % ACROSS;
        const answer = known.value.has(column * ACROSS + y) ? tile(column, y) : ready([]);
        if (answer.state !== 'ready') return answer;
        parts.push(...answer.value);
      }
    const land = parts.some(({ top }) => top.ground)
      ? relief([x0 * SIDE, y0 * SIDE, (x1 + 1) * SIDE, (y1 + 1) * SIDE], GROUND_CELL)
      : null;
    if (land?.state === 'loading') return LOADING;
    const key = `${[x0, y0, x1, y1].join()}|${land?.state}`;
    const list = lists.get(key) ?? joined(parts, land?.state === 'ready' ? land.value : null);
    if (lists.size > KEPT_LISTS) lists.clear();
    lists.set(key, list);
    return ready(list);
  };
}
