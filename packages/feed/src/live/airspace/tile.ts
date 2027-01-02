/** One airspace tile of the site (`/airspace/<release>/7/x/y.pbf`, written by `scripts/airspace.ts`). */
import { VectorTile, type VectorTileFeature } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { WORLD, type AirZone, type Bound, type Pos } from '@av/pilot';
import {
  AIRSPACE_KINDS,
  ceilingHighM,
  nzLegacy,
  parseLimitKey,
  TILE_EXTENT as EXTENT,
  TILE_ZOOM,
  type AreaProps
} from '@av/contracts/airspace';

export const SIDE = WORLD / 2 ** TILE_ZOOM;
type Props = Omit<AreaProps, 'e' | 'r'>;
export interface Part extends AirZone {
  readonly id: string;
  readonly cls: string;
  readonly edges: readonly (readonly Pos[])[];
}

/** A published limit: `4500 ft MSL`, `300 m GND`, `95 FL STD` or `UNL`. A flight level counts at its greatest height, with high pressure and warm air. */
export function boundOf(text: string): Bound {
  const limit = parseLimitKey(text);
  const metres = ceilingHighM(limit, 0);
  if (limit.u === 'FL') return { metres, overGround: false, level: limit.v };
  return { metres, overGround: limit.u !== 'UNL' && limit.d === 'GND' };
}
const floorOf = ({ f, lo }: Props): Bound => {
  if (f === '') return { metres: lo, overGround: false };
  const floor = boundOf(f);
  return floor.overGround ? floor : { ...floor, metres: lo };
};
/** The code of an area in its short name: `R Halltal`, `LF-R 45`, `EBD17`. */
const CODE = /(?:^|[ /-])(?:[A-Z]{2}-?)?(TRA|TSA|TMZ|RMZ|P|R|D)(?=[ \d/-]|$)/;
/** Danger areas have the Q of airspace files, because D is a class. */
const codeOf = (short: string): string => CODE.exec(short)?.[1]?.replace(/^D$/, 'Q') ?? '';
/** The kind of an airspace, or null if it has no meaning for a glider. In data from New Zealand open radio zones have the letters of controlled classes. */
function kindOf({ k, c, s, n }: Props): Pick<Part, 'kind' | 'cls'> | null {
  const legacy = k === 'ctl' ? nzLegacy(n, c) : null;
  if (legacy === 'cfz') return null;
  if (legacy === 'mbz') return { kind: 'radio', cls: 'G' };
  return { kind: k, cls: k === 'ctl' ? c : codeOf(s) || c };
}

interface Dot {
  readonly x: number;
  readonly y: number;
}
/** The four sides of a tile: the axis, the position, and the direction to the inside. */
const SIDES = [
  { axis: 'x', other: 'y', at: 0, inwards: 1 },
  { axis: 'x', other: 'y', at: EXTENT, inwards: -1 },
  { axis: 'y', other: 'x', at: 0, inwards: 1 },
  { axis: 'y', other: 'x', at: EXTENT, inwards: -1 }
] as const;
/** Clips a ring to its tile. Tiles overlap at their edges, and overlapping parts would be drawn twice. */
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
/** The edge of a tile through an airspace is not a border. */
const isCut = (a: Dot, b: Dot): boolean =>
  (a.x === b.x && (a.x === 0 || a.x === EXTENT)) || (a.y === b.y && (a.y === 0 || a.y === EXTENT));
/** The parts of a ring that are borders. */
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

const KINDS: ReadonlySet<unknown> = new Set(AIRSPACE_KINDS);
const TEXTS = ['id', 'c', 's', 'n', 'f', 't'] as const;
/** The properties `scripts/airspace.ts` writes. A tile without them fails as a whole rather than lose an area unseen (a TypeError, so it is logged). */
function propsOf({ properties: p }: VectorTileFeature): Props {
  if (KINDS.has(p.k) && typeof p.lo === 'number' && TEXTS.every(key => typeof p[key] === 'string')) return p as Props;
  throw new TypeError(`Airspace area ${String(p.id)} has unknown properties`);
}

function partFrom(feature: VectorTileFeature, place: (dot: Dot) => Pos): Part[] {
  const props = propsOf(feature);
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
      floor: floorOf(props),
      ceiling: boundOf(props.t),
      rings: rings.map(ring => ring.map(place)),
      edges: rings.flatMap(edgesOf).map(edge => edge.map(place))
    }
  ];
}
export function partsOf(bytes: ArrayBuffer, x: number, y: number): readonly Part[] {
  const { layers } = new VectorTile(new PbfReader(bytes));
  /* the site lists only tiles with content, which can be a single name */
  if (!Object.keys(layers).length) throw new Error(`Nothing in ${x}/${y}`);
  const { area } = layers;
  const place = (dot: Dot): Pos => [(x + dot.x / EXTENT) * SIDE, (y + dot.y / EXTENT) * SIDE];
  return Array.from({ length: area?.length ?? 0 }, (_, i) => area!.feature(i)).flatMap(feature =>
    partFrom(feature, place)
  );
}
