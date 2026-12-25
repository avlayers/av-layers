/** Airspace over a view, from the tiles of the site. */
import type { Box } from '@av/pilot';
import type { Airspace } from '../../feed.ts';
import { blank, lackOf, ready, unserved, valueOf, worstLack, type Reading } from '../../reading.ts';
import type { RequestCache } from '../requests.ts';
import { partsOf, SIDE, ZOOM, type Part } from './tile.ts';

export type AirspaceOver = (view: Box) => Reading<readonly Airspace[]>;
interface AirspaceOptions {
  readonly requests: RequestCache;
  readonly base: string;
  /** The airspace release of this build; empty for none. */
  readonly release: string;
  readonly fetchImpl: typeof fetch;
}
/** Number of tiles around the world. */
const ACROSS = 2 ** ZOOM;
/** Greatest number of tiles of a view. The longest route fits. */
const MOST_TILES = 16;
const KEPT_TILES = 32;
const KEPT_LISTS = 12;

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

/** Joins the parts of an airspace from several tiles. */
function joined(parts: readonly Part[]): Airspace[] {
  const whole = new Map<string, Part[]>();
  for (const part of parts) whole.set(part.id, [...(whole.get(part.id) ?? []), part]);
  return [...whole.values()].map((pieces): Airspace => {
    const { id, name, kind, cls, floor, ceiling } = pieces[0]!;
    return {
      id,
      name,
      kind,
      cls,
      floor,
      ceiling,
      rings: pieces.flatMap(({ rings }) => rings),
      edges: pieces.flatMap(({ edges }) => edges),
      hours: unserved('airspace-hours')
    };
  });
}

export function createAirspace({ requests, base, release, fetchImpl }: AirspaceOptions): AirspaceOver {
  const load = async (file: string, signal: AbortSignal): Promise<Response> => {
    const answer = await fetchImpl(`${base}/airspace/${release}/${file}`, { signal });
    if (!answer.ok) throw new Error(`airspace ${answer.status}`);
    return answer;
  };
  /** Tiles that have airspace. */
  const filled = () =>
    requests.ask<ReadonlySet<number>>(
      'airspaces',
      '',
      async signal => new Set((await (await load('tiles.json', signal)).json()) as number[])
    );
  const tile = (x: number, y: number) =>
    requests.ask<readonly Part[]>(
      'airspace',
      `${x},${y}`,
      async signal => partsOf(await (await load(`${ZOOM}/${x}/${y}.pbf`, signal)).arrayBuffer(), x, y),
      { most: KEPT_TILES }
    );
  /* returns the same list for the same tiles, so drawings can compare it by identity */
  const lists = new Map<string, readonly Airspace[]>();
  const listOf = (view: string, answers: readonly Reading<readonly Part[]>[]): readonly Airspace[] => {
    const key = `${view}|${answers.map(({ state }) => Number(state === 'ready')).join('')}`;
    const list = lists.get(key) ?? joined(answers.flatMap(answer => valueOf(answer) ?? []));
    if (lists.size > KEPT_LISTS) lists.clear();
    lists.set(key, list);
    return list;
  };
  return view => {
    /* a build without a release has no airspace data, which is not the same as no airspace */
    if (!release) return blank('failed');
    const known = filled();
    if (known.state !== 'ready') return known;
    const { x0, y0, x1, y1 } = tilesUnder(view);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > MOST_TILES) return blank('outside');
    const answers: Reading<readonly Part[]>[] = [];
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) {
        const column = ((x % ACROSS) + ACROSS) % ACROSS;
        if (known.value.has(column * ACROSS + y)) answers.push(tile(column, y));
      }
    const lack = worstLack(answers.map(lackOf));
    if (lack && !answers.some(({ state }) => state === 'ready')) return lack;
    return ready(listOf([x0, y0, x1, y1].join(), answers), lack);
  };
}
