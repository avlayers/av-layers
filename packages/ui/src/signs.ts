/** Icons, marks and areas without data as SVG text, for drawings and for `Svg`. Their look is in styles/signs.css. */
import { circle, drawing, group, hatching, path, rect, type Box, type Data } from '@av/sky/svg';
import { iconSizes, markSizes, type IconSize, type MarkSize } from '@av/tokens';
import { icons, type IconName, type IconRef } from '@av/tokens/icons';

/** The grid of every icon. */
const GRID = [0, 0, 24, 24] as const;
export interface IconLook {
  /** Heavier strokes, for arrows and plus signs. */
  readonly bold?: boolean;
  readonly filled?: boolean;
}
/** `art` has the strokes of an icon, for code that loads only its own icons. */
export const artSvg = (art: string, size: IconSize = 'md', look: IconLook = {}): string =>
  drawing('icon', { width: iconSizes[size], height: iconSizes[size], view: GRID }, art, { size, ...look });
/** The art of an icon, from its name or as it is. */
const artOf = (icon: IconRef): string => (Object.hasOwn(icons, icon) ? icons[icon as IconName] : icon);
export const iconSvg = (id: IconRef, size?: IconSize, look?: IconLook): string => artSvg(artOf(id), size, look);
/** An icon in a drawing, centred on a point. It has the text colour of the drawing. */
export function artAt(art: string, x: number, y: number, size: IconSize = 'md', data: Data = {}): string {
  const wide = iconSizes[size];
  const place = { x: x - wide / 2, y: y - wide / 2, width: wide, height: wide, view: GRID };
  return drawing('icon', place, art, { size, ...data });
}
export const iconAt = (id: IconRef, x: number, y: number, size?: IconSize, data?: Data): string =>
  artAt(artOf(id), x, y, size, data);

/** `wait` keeps the place of a call that is loading. */
export type MarkKind = 'ok' | 'care' | 'no' | 'unknown' | 'wait';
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
}
const MARK_VIEW = [0, 0, 34, 34] as const;
function markIn(place: Box, kind: MarkKind, { soft = false }: MarkLook, label?: string): string {
  const { ground, sign } = (soft && OUTLINES[kind]) || SHAPES[kind];
  const art = (ground && path('mark-ground', ground)) + (sign && path('mark-sign', sign));
  const sheet = { ...place, view: MARK_VIEW, ...(label === undefined ? {} : { label }) };
  return drawing('mark', sheet, art, { verdict: kind, soft });
}
export const markSvg = (kind: MarkKind, size: MarkSize = 'md', look: MarkLook = {}, label?: string): string =>
  markIn({ width: markSizes[size], height: markSizes[size] }, kind, look, label);
/** A mark in a drawing, centred on a point. */
export function markAt(kind: MarkKind, x: number, y: number, size: MarkSize = 'md', look: MarkLook = {}): string {
  const wide = markSizes[size];
  return markIn({ x: x - wide / 2, y: y - wide / 2, width: wide, height: wide }, kind, look);
}

/** The hatching of an area without data. */
export const hatch = (id: string, box: Box): string => hatching(id, 7) + rect('', { ...box, round: 6 }, { fill: id });
/** Radius of the plate below the sign of `noDataAt`, px. */
const PLATE = 11;
/** What stands over an area without data. */
interface NoData {
  readonly icon?: IconRef | undefined;
  /** The word that a tap on the sign shows, if a tap on the area does not show it. */
  readonly hold?: string;
}
/** The sign over an area without data, centred on a point. */
export const signOver = (x: number, y: number, art: string, data: Data = {}): string =>
  group('', circle('plate', x, y, PLATE) + artAt(art, x, y, 'xs'), data);
export const noDataAt = (x: number, y: number, { icon = 'help', ...data }: NoData = {}): string =>
  signOver(x, y, artOf(icon), data);
/** An area without data in a drawing. */
export const blankAt = (id: string, box: Required<Omit<Box, 'round'>>, icon?: IconRef): string =>
  hatch(id, box) + noDataAt(box.x + box.width / 2, box.y + box.height / 2, { icon });
