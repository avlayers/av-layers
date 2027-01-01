/** Airspace over a view, from the tiles of the site. */
import { tileKey, TILE_ZOOM as ZOOM } from '@av/contracts/airspace';
import { DEVICE_HEADER } from '@av/packs/reply';
import { WORLD, type Box, type Pos } from '@av/pilot';
import { Cache } from '@av/air/cache';
import type { Airspace } from '../../feed.ts';
import { blank, joined, ready, unserved, valueOf, type Reading } from '../../reading.ts';
import { tilesUnder } from '../block.ts';
import type { Load, RequestCache } from '../requests.ts';
import { partsOf, SIDE, type Part } from './tile.ts';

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

const shiftLine = (line: readonly Pos[], dx: number): readonly Pos[] => line.map(([x, y]) => [x + dx, y]);
const shiftPart = (part: Part, dx: number): Part =>
  dx
    ? {
        ...part,
        rings: part.rings.map(ring => shiftLine(ring, dx)),
        edges: part.edges.map(edge => shiftLine(edge, dx))
      }
    : part;

/** Joins the parts of an airspace from several tiles. */
function zonesOf(parts: readonly Part[]): Airspace[] {
  const whole = new Map<string, Part[]>();
  for (const part of parts) {
    // Adjacent tiles can come from different releases. An ID alone cannot establish identical limits.
    const { id, kind, cls, name, floor, ceiling } = part;
    const key = JSON.stringify([id, kind, cls, name, floor, ceiling]);
    const pieces = whole.get(key);
    if (pieces) pieces.push(part);
    else whole.set(key, [part]);
  }
  return [...whole.values()].map((pieces): Airspace => ({
    ...pieces[0]!,
    rings: pieces.flatMap(({ rings }) => rings),
    edges: pieces.flatMap(({ edges }) => edges),
    hours: unserved('airspace-hours')
  }));
}

export function createAirspace({
  requests,
  base,
  release,
  fetchImpl
}: AirspaceOptions): (view: Box) => Reading<readonly Airspace[]> {
  const load =
    <T>(file: string, decode: (response: Response) => Promise<T>): Load<T> =>
    async (signal, publish) => {
      const answer = await fetchImpl(`${base}/airspace/${release}/${file}`, { signal });
      if (!answer.ok) {
        void answer.body?.cancel().catch(() => {});
        throw new Error(`airspace ${answer.status}`);
      }
      const value = await decode(answer);
      /* Exact hits are unmarked. A compatible older release can be drawn, but cannot establish absence. */
      if (!answer.headers.has(DEVICE_HEADER)) return value;
      publish(value);
      return blank('offline');
    };
  const index = load('tiles.json', async response => new Set((await response.json()) as number[]));
  const tile = (x: number, y: number) =>
    requests.read(
      'airspace',
      `${release}/${x},${y}`,
      load(`${ZOOM}/${x}/${y}.pbf`, async response => partsOf(await response.arrayBuffer(), x, y)),
      { max: KEPT_TILES }
    );
  /* returns the same list for the same loaded tiles and world copies, so drawings can compare it by identity */
  const lists = new Cache<string, readonly Airspace[]>(12);
  const listOf = (
    key: string,
    parts: readonly (readonly Part[] | null)[],
    shifts: readonly number[]
  ): readonly Airspace[] =>
    lists.of(
      key,
      () => zonesOf(parts.flatMap((part, i) => (part ?? []).map(one => shiftPart(one, shifts[i]!)))),
      parts
    );
  return view => {
    /* a build without a release has no airspace data, which is not the same as no airspace */
    if (!release) return blank('failed');
    const block = tilesUnder(view, SIDE, MAX_TILES);
    if (!block) return blank('outside');
    const known = requests.read('airspaces', release, index);
    if (known.state !== 'ready') return known;
    const present = block.tiles.flatMap(([x, y], i) => {
      if (!known.value.has(tileKey(x, y))) return [];
      const rawX = block.left + (i % block.wide);
      return [{ x, y, rawX, dx: Math.floor(rawX / ACROSS) * WORLD }];
    });
    const answers = present.map(({ x, y }) => tile(x, y));
    const zones = joined(answers, () =>
      listOf(
        present.map(({ rawX, y }) => `${rawX},${y}`).join(';'),
        answers.map(valueOf),
        present.map(({ dx }) => dx)
      )
    );
    /* The index can withhold completeness, but does not itself supply a loaded tile. */
    return zones.state === 'ready' && known.rest && !zones.rest ? ready(zones.value, known.rest) : zones;
  };
}
