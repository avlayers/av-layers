/** Airspace seen from the side: which parts of a line are in a zone, and the edges of the zone above them. */
import type { Airspace } from '@av/feed';
import { isRestrictive, isUnder, limitsOver, type Pos } from '@av/pilot';
import { zoneWords } from '@av/charts';
import { clamp, f, minBy } from '@av/air/math';
import { path, widthOf, words, type Hit } from '@av/sky/svg';
import { format, placeText, type Command } from '@av/state';

/** A place on a line: metres from its start, and the ground there, m above the sea. */
export interface Along {
  readonly metres: number;
  readonly at: Pos;
  readonly ground: number;
}
export type Piece = readonly Along[];
/** The parts of a line inside of a zone. Each ends with the first place outside again. */
export function piecesIn(zone: Airspace, line: readonly Along[]): readonly Piece[] {
  const pieces: Along[][] = [];
  let open: Along[] | null = null;
  for (const place of line) {
    const isIn = isUnder(zone, place.at);
    if (isIn && !open) {
      open = [];
      pieces.push(open);
    }
    open?.push(place);
    if (!isIn) open = null;
  }
  return pieces;
}
export const middleOf = (piece: Piece): Along => piece[piece.length >> 1]!;

interface Paper {
  x(metres: number): number;
  y(z: number): number;
  readonly w: number;
  readonly h: number;
}
type Point = readonly [x: number, y: number];
interface Band {
  /** Outline of the zone above the piece. */
  readonly d: string;
  readonly left: number;
  readonly wide: number;
  /** Upper and lower edge above the middle of the piece. */
  readonly top: number;
  readonly low: number;
}
/** An edge given above the ground follows it, every other one is level. */
export function bandOver(zone: Airspace, piece: Piece, { x, y, h }: Paper): Band {
  const edge = (which: 0 | 1, places: Piece): readonly Point[] =>
    places.map(({ metres, ground }) => [x(metres), clamp(y(limitsOver(zone, ground)[which]), 0, h)]);
  const ends = [piece[0]!, piece.at(-1)!];
  const top = edge(1, zone.ceiling.overGround ? piece : ends);
  const low = edge(0, zone.floor.overGround ? piece : ends);
  const outline = [...top, ...[...low].reverse()].map(([px, py]) => `${f(px)} ${f(py)}`);
  const [from, to] = ends.map(({ metres }) => x(metres)) as [number, number];
  const middle = [middleOf(piece)];
  return {
    d: `M${outline.join('L')}Z`,
    left: Math.min(from, to),
    wide: Math.abs(to - from),
    top: edge(1, middle)[0]![1],
    low: edge(0, middle)[0]![1]
  };
}

/** Smaller bands are not drawn, px. */
const MIN = 3;
/** Height of a name, and its baseline below its upper edge, px. */
const TEXT = { high: 17, base: 12 };
/** Height of the area that opens the zone, px. */
const TOUCH = 26;
/** The part of a zone over a line, with its class and limit. */
interface Cut {
  readonly zone: Airspace;
  readonly piece: Piece;
  readonly band: Band;
  readonly text: string;
  /** Width of the text, px. */
  readonly wide: number;
}
function cutsOf(zone: Airspace, line: readonly Along[], paper: Paper): readonly Cut[] {
  return piecesIn(zone, line).flatMap(piece => {
    const band = bandOver(zone, piece, paper);
    if (band.low - band.top < MIN || band.wide < MIN) return [];
    const { ground } = middleOf(piece);
    const room = limitsOver(zone, ground);
    const text = zoneWords(format(), zone, room, room[0] <= ground);
    return [{ zone, piece, band, text, wide: widthOf(text, 'xs') + 6 }];
  });
}
/** The name of a zone in a picture, which opens it, and the space it takes, px. */
export interface ZoneName {
  readonly hit: Hit;
  readonly art: string;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}
/** A name with its middle and its lower edge at a point. */
function nameAt({ zone, piece, text, wide }: Cut, middle: number, bottom: number): ZoneName {
  const look = { size: 'xs', anchor: 'middle', zone: zone.kind } as const;
  const box = { x: middle - wide / 2, y: bottom - TOUCH, width: wide, height: TOUCH };
  const base = bottom - TEXT.high + TEXT.base;
  const act: Command = `zone:${zone.id};${placeText(middleOf(piece).at)}`;
  return {
    hit: { box, act, key: `${act}:${piece[0]!.metres}`, label: zone.name },
    art: words('airspace-name', middle, base, text, look),
    left: middle - wide / 2,
    right: middle + wide / 2,
    top: bottom - TEXT.high,
    bottom
  };
}
const isInside = ({ band: { wide, top, low }, ...cut }: Cut): boolean => wide > cut.wide && low - top > TEXT.high;
const nameIn = (cut: Cut): ZoneName => nameAt(cut, cut.band.left + cut.band.wide / 2, cut.band.low);
/** A name above a band that is too small for it, or below. */
function namesBeside(cut: Cut, { w, h }: Paper): readonly ZoneName[] {
  const { left, wide, top, low } = cut.band;
  const middle = clamp(left + wide / 2, cut.wide / 2, w - cut.wide / 2);
  return [top, low + TEXT.high]
    .map(bottom => nameAt(cut, middle, bottom))
    .filter(name => name.top >= 0 && name.bottom < h);
}
const isOver = (a: ZoneName, b: ZoneName): boolean =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
/** Airspace that matters along a line, at its real heights. The names belong above the rest of a picture. A zone has at least one if there is room. */
export function airspaceAlong(line: readonly Along[], zones: readonly Airspace[], paper: Paper) {
  const all = zones.filter(isRestrictive).map(zone => cutsOf(zone, line, paper));
  const names = all.flatMap(cuts => cuts.filter(isInside).map(nameIn));
  for (const cuts of all) {
    const widest = cuts.some(isInside) ? null : minBy(cuts, ({ band }) => -band.wide);
    const free = widest && namesBeside(widest, paper).find(name => !names.some(other => isOver(name, other)));
    if (free) names.push(free);
  }
  const areas = all.flat().map(({ zone, band }) => path('airspace-cut', band.d, { zone: zone.kind }));
  return { areas: areas.join(''), names };
}
