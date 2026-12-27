/** Airspace over a view, from the tiles of the site. */
import type { Box } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import type { Airspace } from '../../feed.ts';
import { blank, joined, unserved, valueOf, type Reading } from '../../reading.ts';
import { tilesUnder } from '../block.ts';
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
const MAX_TILES = 16;
const KEPT_TILES = 32;

/** Joins the parts of an airspace from several tiles. */
function zonesOf(parts: readonly Part[]): Airspace[] {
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
    requests.read<ReadonlySet<number>>(
      'airspaces',
      '',
      async signal => new Set((await (await load('tiles.json', signal)).json()) as number[])
    );
  const tile = (x: number, y: number) =>
    requests.read<readonly Part[]>(
      'airspace',
      `${x},${y}`,
      async signal => partsOf(await (await load(`${ZOOM}/${x}/${y}.pbf`, signal)).arrayBuffer(), x, y),
      { max: KEPT_TILES }
    );
  /* returns the same list for the same tiles, so drawings can compare it by identity */
  const lists = new Cache<string, readonly Airspace[]>(12);
  const listOf = (view: string, answers: readonly Reading<readonly Part[]>[]): readonly Airspace[] =>
    lists.of(`${view}|${answers.map(({ state }) => Number(state === 'ready')).join('')}`, () =>
      zonesOf(answers.flatMap(answer => valueOf(answer) ?? []))
    );
  return view => {
    /* a build without a release has no airspace data, which is not the same as no airspace */
    if (!release) return blank('failed');
    const known = filled();
    if (known.state !== 'ready') return known;
    const block = tilesUnder(view, SIDE, MAX_TILES);
    if (!block) return blank('outside');
    const { left, top, tiles } = block;
    const answers = tiles.filter(([x, y]) => known.value.has(x * ACROSS + y)).map(at => tile(...at));
    return joined(answers, () => listOf([left, top, tiles.length].join(), answers));
  };
}
