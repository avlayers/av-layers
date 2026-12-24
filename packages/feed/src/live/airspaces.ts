/** Airspace out of the tiles the site already ships (`/airspace/<release>/7/x/y.pbf`, written by `scripts/airspace.ts`). */
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { WORLD, type Pos, type Relief } from '@av/pilot';
import type { Airspace, Box } from '../feed.ts';
import { blank, LOADING, ready, unserved, type Reading } from '../reading.ts';
import type { Asks } from './asks.ts';

const ZOOM = 7;
const EXTENT = 8192;
const SIDE = WORLD / 2 ** ZOOM;
const MOST_TILES = 9;
const FOOT = 0.3048;
/** One part of an airspace in a tile: how it draws, its class, its name and its limits as published. */
interface Props {
  readonly id: string;
  readonly k: Airspace['kind'];
  readonly c: string;
  readonly n: string;
  readonly f: string;
  readonly t: string;
  readonly lo: number;
}
interface Part {
  readonly id: string;
  readonly name: string;
  readonly kind: Airspace['kind'];
  readonly cls: string;
  readonly low: number;
  readonly top: Top;
  readonly rings: readonly (readonly Pos[])[];
  readonly edges: readonly (readonly Pos[])[];
}
/** A ceiling: metres above the sea, or above the ground under it. */
interface Top {
  readonly metres: number;
  readonly ground: boolean;
}

/** A published ceiling, `4500 ft MSL`, `95 FL STD` or `UNL`, at its highest: a flight level lies higher in warm air under high pressure. */
export function ceiling(text: string): Top {
  if (text === 'UNL') return { metres: Infinity, ground: false };
  const [value = '', unit, datum] = text.split(' ');
  const v = Number(value);
  return unit === 'FL'
    ? { metres: (v * 100 * FOOT + 300) * 1.08, ground: false }
    : { metres: unit === 'ft' ? v * FOOT : v, ground: datum === 'GND' };
}
/** New Zealand's files give its open radio zones the letters of controlled classes. */
const local = (props: Props): Pick<Part, 'kind' | 'cls'> | null =>
  props.k !== 'ctl'
    ? { kind: props.k, cls: props.c }
    : props.c === 'B' && /^NZC\d.*\bCFZ\b/i.test(props.n)
      ? null
      : props.c === 'A' && /^NZB\d.*\bMBZ\b/i.test(props.n)
        ? { kind: 'radio', cls: 'G' }
        : { kind: 'ctl', cls: props.c };

interface Dot {
  readonly x: number;
  readonly y: number;
}
/** Cuts a ring to its tile. Tiles carry a margin around them that the neighbours hold too; two of them would paint it twice. */
function clip(ring: readonly Dot[]): readonly Dot[] {
  let out = ring;
  for (const [axis, other, limit, way] of [
    ['x', 'y', 0, 1],
    ['x', 'y', EXTENT, -1],
    ['y', 'x', 0, 1],
    ['y', 'x', EXTENT, -1]
  ] as const) {
    const inside = (p: Dot): boolean => (p[axis] - limit) * way >= 0;
    out = out.flatMap((p, i) => {
      const q = out[(i + out.length - 1) % out.length]!;
      const here = inside(p);
      const k = (limit - q[axis]) / (p[axis] - q[axis]);
      return [
        ...(here !== inside(q)
          ? [{ [axis]: limit, [other]: q[other] + (p[other] - q[other]) * k } as unknown as Dot]
          : []),
        ...(here ? [p] : [])
      ];
    });
  }
  return out;
}
/** Where a tile cuts through an airspace there is no border to draw. */
const isCut = (a: Dot, b: Dot): boolean =>
  (a.x === b.x && (a.x === 0 || a.x === EXTENT)) || (a.y === b.y && (a.y === 0 || a.y === EXTENT));

function partsOf(bytes: ArrayBuffer, x: number, y: number): readonly Part[] {
  const layer = new VectorTile(new PbfReader(bytes)).layers.area;
  const out: Part[] = [];
  const place = (p: Dot): Pos => [(x + p.x / EXTENT) * SIDE, (y + p.y / EXTENT) * SIDE];
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const feature = layer!.feature(i);
    const props = feature.properties as unknown as Props;
    const says = local(props);
    if (!says) continue;
    const rings = feature
      .loadGeometry()
      .map(ring => clip(ring.slice(0, -1)))
      .filter(ring => ring.length > 2);
    const edges: Pos[][] = [];
    for (const ring of rings) {
      let edge: Pos[] = [];
      ring.forEach((p, n) => {
        const q = ring[(n + 1) % ring.length]!;
        if (isCut(p, q)) {
          if (edge.length > 1) edges.push(edge);
          edge = [];
        } else edge.push(...(edge.length ? [] : [place(p)]), place(q));
      });
      if (edge.length > 1) edges.push(edge);
    }
    if (rings.length)
      out.push({
        id: props.id,
        name: props.n,
        ...says,
        low: props.lo,
        top: ceiling(props.t),
        rings: rings.map(ring => ring.map(place)),
        edges
      });
  }
  return out;
}

export type AirspaceOver = (view: Box) => Reading<readonly Airspace[]>;
export function createAirspace({
  asks,
  base,
  release,
  fetchImpl,
  relief
}: {
  readonly asks: Asks;
  readonly base: string;
  readonly release: string;
  readonly fetchImpl: typeof fetch;
  readonly relief: (view: Box, cell: number) => Reading<Relief>;
}): AirspaceOver {
  const known = () =>
    asks.ask<ReadonlySet<number>>('airspaces', '', async signal => {
      const answer = await fetchImpl(`${base}/airspace/${release}/tiles.json`, { signal });
      if (!answer.ok) throw new Error(`airspace ${answer.status}`);
      return new Set((await answer.json()) as number[]);
    });
  const tile = (x: number, y: number) =>
    asks.ask<readonly Part[]>(
      'airspace',
      `${x},${y}`,
      async signal => {
        const answer = await fetchImpl(`${base}/airspace/${release}/${ZOOM}/${x}/${y}.pbf`, { signal });
        if (!answer.ok) throw new Error(`airspace ${answer.status}`);
        return partsOf(await answer.arrayBuffer(), x, y);
      },
      { most: 24 }
    );
  const made = new Map<string, readonly Airspace[]>();
  return view => {
    /* a build without a release knows nothing about airspace, and says so instead of showing an empty sky */
    if (!release) return blank('failed');
    const held = known();
    if (held.state !== 'ready') return held;
    const across = 2 ** ZOOM;
    const x0 = Math.floor(view[0] / SIDE);
    const x1 = Math.floor(view[2] / SIDE);
    const y0 = Math.max(0, Math.floor(view[1] / SIDE));
    const y1 = Math.min(across - 1, Math.floor(view[3] / SIDE));
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > MOST_TILES) return ready([]);
    const parts: Part[] = [];
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) {
        const column = ((x % across) + across) % across;
        if (!held.value.has(column * across + y)) continue;
        const one = tile(column, y);
        if (one.state !== 'ready') return one.state === 'loading' ? LOADING : one;
        parts.push(...one.value);
      }
    const land = parts.some(({ top }) => top.ground)
      ? relief([x0 * SIDE, y0 * SIDE, (x1 + 1) * SIDE, (y1 + 1) * SIDE], 1200)
      : null;
    if (land?.state === 'loading') return LOADING;
    const key = `${[x0, y0, x1, y1].join()}|${land?.state}`;
    const same = made.get(key);
    if (same) return ready(same);
    /* pieces of one airspace from several tiles become one again */
    const whole = new Map<string, { part: Part; rings: (readonly Pos[])[]; edges: (readonly Pos[])[] }>();
    for (const part of parts) {
      const one = whole.get(part.id);
      if (one) {
        one.rings.push(...part.rings);
        one.edges.push(...part.edges);
      } else whole.set(part.id, { part, rings: [...part.rings], edges: [...part.edges] });
    }
    const highest = (rings: readonly (readonly Pos[])[]): number =>
      land?.state === 'ready' ? rings.flat().reduce((most, at) => Math.max(most, land.value.at(...at) ?? 0), 0) : 4000;
    const list = [...whole.values()].map(({ part: { name, kind, cls, low, top }, rings, edges }): Airspace => ({
      name,
      kind,
      cls,
      low,
      high: top.metres + (top.ground ? highest(rings) : 0),
      rings,
      edges,
      hours: unserved('airspace-hours')
    }));
    if (made.size > 12) made.clear();
    made.set(key, list);
    return ready(list);
  };
}
