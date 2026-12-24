/** One tile of airspace as the site ships it (`/airspace/<release>/7/x/y.pbf`, written by `scripts/airspace.ts`). */
import { VectorTile, type VectorTileFeature } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { WORLD, type Pos } from '@av/pilot';
import type { Airspace } from '../../feed.ts';

export const ZOOM = 7;
/** Side of a tile in world units, and in units of its own. */
export const SIDE = WORLD / 2 ** ZOOM;
const EXTENT = 8192;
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
/** A ceiling: metres above the sea, or above the ground under it. */
interface Top {
  readonly metres: number;
  readonly ground: boolean;
}
export interface Part {
  readonly id: string;
  readonly name: string;
  readonly kind: Airspace['kind'];
  readonly cls: string;
  readonly low: number;
  readonly top: Top;
  readonly rings: readonly (readonly Pos[])[];
  readonly edges: readonly (readonly Pos[])[];
}

/** A published ceiling, `4500 ft MSL`, `95 FL STD` or `UNL`, at its highest: a flight level lies higher in warm air under high pressure. */
export function ceiling(text: string): Top {
  if (text === 'UNL') return { metres: Infinity, ground: false };
  const [value = '', unit, datum] = text.split(' ');
  const height = Number(value);
  if (unit === 'FL') return { metres: (height * 100 * FOOT + 300) * 1.08, ground: false };
  return { metres: unit === 'ft' ? height * FOOT : height, ground: datum === 'GND' };
}
/** What an airspace asks of a pilot, or null for nothing. New Zealand's files give its open radio zones the letters of controlled classes. */
function kindOf({ k, c, n }: Props): Pick<Part, 'kind' | 'cls'> | null {
  if (k === 'ctl' && c === 'B' && /^NZC\d.*\bCFZ\b/i.test(n)) return null;
  if (k === 'ctl' && c === 'A' && /^NZB\d.*\bMBZ\b/i.test(n)) return { kind: 'radio', cls: 'G' };
  return { kind: k, cls: c };
}

interface Dot {
  readonly x: number;
  readonly y: number;
}
/** The four sides of a tile: along which axis, where, and which way is in. */
const SIDES = [
  { axis: 'x', other: 'y', at: 0, inwards: 1 },
  { axis: 'x', other: 'y', at: EXTENT, inwards: -1 },
  { axis: 'y', other: 'x', at: 0, inwards: 1 },
  { axis: 'y', other: 'x', at: EXTENT, inwards: -1 }
] as const;
/** Cuts a ring to its tile. Tiles carry a margin around them that the neighbours hold too; two of them would paint it twice. */
function clip(ring: readonly Dot[]): readonly Dot[] {
  let out = ring;
  for (const { axis, other, at, inwards } of SIDES) {
    const isInside = (dot: Dot): boolean => (dot[axis] - at) * inwards >= 0;
    const crossing = (a: Dot, b: Dot): Dot => {
      const along = a[other] + (b[other] - a[other]) * ((at - a[axis]) / (b[axis] - a[axis]));
      return axis === 'x' ? { x: at, y: along } : { x: along, y: at };
    };
    out = out.flatMap((dot, i, all) => {
      const before = all.at(i - 1)!;
      const crossed = isInside(before) === isInside(dot) ? [] : [crossing(before, dot)];
      return isInside(dot) ? [...crossed, dot] : crossed;
    });
  }
  return out;
}
/** Where a tile cuts through an airspace there is no border to draw. */
const isCut = (a: Dot, b: Dot): boolean =>
  (a.x === b.x && (a.x === 0 || a.x === EXTENT)) || (a.y === b.y && (a.y === 0 || a.y === EXTENT));
/** The parts of a ring that are a border. */
function edgesOf(ring: readonly Dot[]): Dot[][] {
  const edges: Dot[][] = [[]];
  ring.forEach((dot, i) => {
    const next = ring[(i + 1) % ring.length]!;
    if (isCut(dot, next)) edges.push([]);
    else if (edges.at(-1)!.length) edges.at(-1)!.push(next);
    else edges.at(-1)!.push(dot, next);
  });
  return edges.filter(edge => edge.length > 1);
}

function partFrom(feature: VectorTileFeature, place: (dot: Dot) => Pos): Part[] {
  const props = feature.properties as unknown as Props;
  const kind = kindOf(props);
  const rings = feature
    .loadGeometry()
    .map(ring => clip(ring.slice(0, -1)))
    .filter(ring => ring.length > 2);
  if (!kind || !rings.length) return [];
  return [
    {
      id: props.id,
      name: props.n,
      ...kind,
      low: props.lo,
      top: ceiling(props.t),
      rings: rings.map(ring => ring.map(place)),
      edges: rings.flatMap(edgesOf).map(edge => edge.map(place))
    }
  ];
}
export function partsOf(bytes: ArrayBuffer, x: number, y: number): readonly Part[] {
  const layer = new VectorTile(new PbfReader(bytes)).layers.area;
  const place = (dot: Dot): Pos => [(x + dot.x / EXTENT) * SIDE, (y + dot.y / EXTENT) * SIDE];
  return Array.from({ length: layer?.length ?? 0 }, (_, i) => layer!.feature(i)).flatMap(feature =>
    partFrom(feature, place)
  );
}
