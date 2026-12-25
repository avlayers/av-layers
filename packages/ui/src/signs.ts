/** Icons, marks and areas without data as SVG text, for drawings and for `Svg`. Their look is in styles/signs.css. */
import { rises } from '@av/sky';
import { drawing, group, hatching, path, rect, type Box, type Data } from '@av/sky/svg';
import { iconSizes, liftArrows, liftStep, markSizes, type IconSize, type MarkSize } from '@av/tokens';
import { icons, type IconName } from '@av/tokens/icons';

/** The grid of every icon. */
const GRID = [0, 0, 24, 24] as const;
export interface IconLook {
  /** Heavier strokes, for arrows and plus signs. */
  readonly bold?: boolean;
  readonly filled?: boolean;
}
export const iconSvg = (id: IconName, size: IconSize = 'md', look: IconLook = {}): string =>
  drawing('icon', { width: iconSizes[size], height: iconSizes[size], view: GRID }, icons[id], { size, ...look });
/** An icon in a drawing, centred on a point. It has the text colour of the drawing. */
export function iconAt(id: IconName, x: number, y: number, size: IconSize = 'md', data: Data = {}): string {
  const wide = iconSizes[size];
  const place = { x: x - wide / 2, y: y - wide / 2, width: wide, height: wide, view: GRID };
  return drawing('icon', place, icons[id], { size, ...data });
}

/** `wait` keeps the place of a call that is loading. */
export type MarkKind = 'ok' | 'care' | 'no' | 'unknown' | 'none' | 'wait';
interface Shape {
  readonly ground: string;
  readonly sign: string;
}
/** A circle, a triangle and a square with a sign each, so a call reads without colour. */
const SHAPES: Readonly<Record<MarkKind, Shape>> = {
  ok: { ground: 'M17 1a16 16 0 1 0 0 32a16 16 0 1 0 0-32z', sign: 'M9.5 17.5l5.2 5.4L25 11.8' },
  care: { ground: 'M17 2.8L32 30.7H2z', sign: 'M17 12v8.7M17 25.8v.5' },
  no: {
    ground: 'M7 1h20a6 6 0 0 1 6 6v20a6 6 0 0 1-6 6H7a6 6 0 0 1-6-6V7a6 6 0 0 1 6-6z',
    sign: 'M10 10l14 14M24 10L10 24'
  },
  unknown: {
    ground: 'M17 2.6a14.4 14.4 0 1 0 0 28.8a14.4 14.4 0 1 0 0-28.8z',
    sign: 'M13.2 13.6a4 4 0 1 1 5.6 3.7c-1.2.6-1.8 1.3-1.8 2.7M17 24.3v.4'
  },
  none: { ground: '', sign: 'M9.5 17h15' },
  wait: { ground: '', sign: '' }
};
/** Marks that were not checked in full are outlines, a little smaller so that their dashes stay on the paper. */
const OUTLINES: Readonly<Partial<Record<MarkKind, Shape>>> = {
  ok: { ground: 'M17 2.6a14.4 14.4 0 1 0 0 28.8a14.4 14.4 0 1 0 0-28.8z', sign: 'M10.5 17.5l4.6 4.8L24 12.8' },
  care: { ground: 'M17 4L31 30H3z', sign: 'M17 13v7.4M17 25v.5' },
  no: {
    ground: 'M7.6 2.6h18.8a5 5 0 0 1 5 5v18.8a5 5 0 0 1-5 5H7.6a5 5 0 0 1-5-5V7.6a5 5 0 0 1 5-5z',
    sign: 'M11 11l12 12M23 11L11 23'
  }
};
export interface MarkLook {
  /** A check is missing. */
  readonly soft?: boolean;
  /** For a background in the colour of the call. */
  readonly inverse?: boolean;
}
const MARK_VIEW = [0, 0, 34, 34] as const;
function markIn(place: Box, kind: MarkKind, { soft = false, inverse = false }: MarkLook, label?: string): string {
  const { ground, sign } = (soft && OUTLINES[kind]) || SHAPES[kind];
  const art = (ground && path('mark-ground', ground)) + (sign && path('mark-sign', sign));
  const sheet = { ...place, view: MARK_VIEW, ...(label === undefined ? {} : { label }) };
  return drawing('mark', sheet, art, { verdict: kind, soft, inverse: inverse && !soft });
}
export const markSvg = (kind: MarkKind, size: MarkSize = 'md', look: MarkLook = {}, label?: string): string =>
  markIn({ width: markSizes[size], height: markSizes[size] }, kind, look, label);
/** A mark in a drawing, centred on a point. */
export function markAt(kind: MarkKind, x: number, y: number, size: MarkSize = 'md', look: MarkLook = {}): string {
  const wide = markSizes[size];
  return markIn({ x: x - wide / 2, y: y - wide / 2, width: wide, height: wide }, kind, look);
}

/** The most arrows that fit into the sign. */
const MOST = 3;
/** A climb rate as arrows in the colour of its step. A dash is no lift. */
export function chevronsSvg(climb: number, size: IconSize = 'md'): string {
  const count = rises(climb) ? Math.min(liftArrows(climb), MOST) : 0;
  const arrows = Array.from({ length: count }, (_, i) => `M6 ${19 - i * 6}l6-5 6 5`);
  const sheet = { width: iconSizes[size], height: iconSizes[size], view: GRID };
  return drawing('chevrons', sheet, path('', arrows.join('') || 'M6 13h12'), { lift: liftStep(climb) });
}

/** The hatching of an area without data. */
export const hatch = (id: string, box: Box): string =>
  hatching(id, 7, 45) + rect('', { ...box, round: 6 }, { fill: id });
/** An area without data in a drawing, with the icon of what is missing. */
export function blankAt(id: string, box: Required<Omit<Box, 'round'>>, icon?: IconName): string {
  const { x, y, width, height } = box;
  const size: IconSize = height < iconSizes.md + 4 ? 'xs' : 'md';
  const wide = iconSizes[size];
  const signs: readonly IconName[] = icon ? [icon, 'off'] : ['off'];
  const across = signs.length * (wide + 4) - 4;
  const [middle, line] = [x + width / 2, y + height / 2];
  const plate = { x: middle - across / 2 - 7, y: line - wide / 2 - 2, width: across + 14, height: wide + 4 };
  const art = signs.map((sign, i) => iconAt(sign, middle - across / 2 + wide / 2 + i * (wide + 4), line, size));
  return hatch(id, box) + group('blank-sign', rect('plate', { ...plate, round: plate.height / 2 }) + art.join(''));
}
