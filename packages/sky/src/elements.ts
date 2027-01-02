/**
 * Builds SVG as text. An element gets its geometry, a class and data; its look is in the stylesheets of the drawings (`@layer drawing`).
 * All text and data is escaped here.
 */
import { drawnScale, type DrawnSize } from '@av/tokens';
import { f } from '@av/air/math';
import type { Command, Slide } from '@av/state';

/**
 * Data of an element. A number becomes a custom property the stylesheet calculates with, a word or `true` a data attribute it selects by:
 * `{ cover: 0.4, verdict: 'care' }` is `data-verdict="care" style="--cover:0.4"`. `fill`, `clip` and `filter` are ids of a gradient or
 * pattern, a clip path and a filter in the same drawing. `act` is the command of a tap.
 */
export type Data = Readonly<Record<string, number | string | boolean | null | undefined>> & {
  readonly act?: Command | null | undefined;
  readonly slide?: Slide | undefined;
};
const ESCAPES = [
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;']
] as const;
export const escapeText = (text: string): string =>
  /[&<>"]/.test(text) ? ESCAPES.reduce((safe, [sign, name]) => safe.replaceAll(sign, name), text) : text;
/** The original of an escaped text. */
export const plainText = (safe: string): string =>
  ESCAPES.reduceRight((text, [sign, name]) => text.replaceAll(name, sign), safe);

/** The fragment is also an unquoted CSS url. Keep parentheses and quotes inside it. */
const fragment = (id: string): string =>
  encodeURIComponent(id).replace(/['()]/g, sign => `%${sign.charCodeAt(0).toString(16)}`);
export const rounded = (value: number): number => Math.round(value * 1000) / 1000;
/** Calls `put` with each attribute of an element, unescaped: its class, data and references in their order, then its custom properties. */
function spell(name: string, data: Data, put: (attribute: string, value: string) => void): void {
  if (name) put('class', name);
  let style = '';
  for (const [key, value] of Object.entries(data)) {
    if (!/^[\w-]+$/.test(key)) continue;
    const reference = key === 'clip' ? 'clip-path' : (key === 'fill' || key === 'filter') && key;
    if (typeof value === 'number') style += `--${key}:${rounded(value)};`;
    else if (reference) {
      if (value) put(reference, `url(#${fragment(String(value))})`);
    } else if (value === true) put(`data-${key}`, '');
    else if (value) put(`data-${key}`, value);
  }
  if (style) put('style', style);
}
/** One attribute as markup. */
const written = (attribute: string, value: string): string => ` ${attribute}="${escapeText(value)}"`;
export function attributes(name: string, data: Data): string {
  let out = '';
  spell(name, data, (attribute, value) => {
    out += written(attribute, value);
  });
  return out;
}

export const path = (name: string, d: string, data: Data = {}): string =>
  `<path${attributes(name, data)} d="${escapeText(d)}"/>`;
export const circle = (name: string, x: number, y: number, r: number, data: Data = {}): string =>
  `<circle${attributes(name, data)} cx="${f(x)}" cy="${f(y)}" r="${f(r)}"/>`;

export interface Box {
  readonly x?: number;
  readonly y?: number;
  readonly width: number;
  readonly height: number;
  /** Corner radius. */
  readonly round?: number;
}
export const rect = (name: string, { x = 0, y = 0, width, height, round = 0 }: Box, data: Data = {}): string =>
  `<rect${attributes(name, data)} x="${f(x)}" y="${f(y)}" width="${f(Math.max(0, width))}" height="${f(Math.max(0, height))}"${round ? ` rx="${f(round)}"` : ''}/>`;

interface TextData extends Data {
  readonly size?: DrawnSize;
  readonly anchor?: 'middle' | 'end' | undefined;
}
/** Text on its baseline. `small` follows it in a smaller size. */
export const words = (name: string, x: number, y: number, text: string, data: TextData = {}, small = ''): string =>
  `<text${attributes(name, data)} x="${f(x)}" y="${f(y)}">${escapeText(text)}${small && `<tspan dx="3">${escapeText(small)}</tspan>`}</text>`;
/**
 * Widths of characters in our typeface in its strong weight, em. Each has the first one that fits.
 * Source: about the mean advance width of each group in Inter at weight 740 (`weights.strong`); measured in Chromium in Jan 2027 as .32, .41, .98, .70, .63 and .62.
 */
const WIDTHS: readonly (readonly [letters: RegExp, ems: number])[] = [
  [/[ijlI .,:;'’|!]/, 0.27],
  [/[frt1()/-]/, 0.42],
  [/[mwMW@%]/, 0.93],
  [/\p{Lu}/u, 0.73],
  [/\d/, 0.65],
  [/[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Hang}]/u, 1],
  [/./su, 0.61]
];
const known = new Map<string, number>();
function emOf(letter: string): number {
  const cached = known.get(letter);
  if (cached !== undefined) return cached;
  const ems = WIDTHS.find(([letters]) => letters.test(letter))![1];
  known.set(letter, ems);
  return ems;
}
/** Width of a text, em. */
export const emsOf = (text: string): number => [...text].reduce((sum, letter) => sum + emOf(letter), 0);
/** Width of a text in a drawing, px. */
export const widthOf = (text: string, size: DrawnSize): number => emsOf(text) * drawnScale[size];

interface Shift {
  readonly x?: number;
  readonly y?: number;
  /** Degrees clockwise. */
  readonly turn?: number;
  readonly scale?: number;
  /** -1 mirrors left and right. */
  readonly side?: 1 | -1;
}
export const group = (name: string, content: string, data: Data = {}): string =>
  `<g${attributes(name, data)}>${content}</g>`;
interface SliderValue {
  readonly label: string;
  readonly now: number;
  /** The lowest and the highest value. */
  readonly range: readonly [from: number, to: number];
  /** The value in words. */
  readonly text?: string;
}
/** The attributes of a slider for the keyboard and screen readers. */
export const asSlider = ({ label, now, range: [from, to], text }: SliderValue) =>
  ({
    role: 'slider',
    tabindex: 0,
    'aria-label': label,
    'aria-valuenow': now,
    'aria-valuemin': from,
    'aria-valuemax': to,
    'aria-valuetext': text
  }) as const;
/** Moves, turns and scales a drawing. */
export function placed({ x = 0, y = 0, turn = 0, scale = 1, side = 1 }: Shift, content: string): string {
  const parts = [
    `translate(${f(x)} ${f(y)})`,
    ...(scale === 1 && side === 1 ? [] : [`scale(${rounded(scale * side)} ${rounded(scale)})`]),
    ...(turn ? [`rotate(${Math.round(turn)})`] : [])
  ];
  return `<g transform="${parts.join(' ')}">${content}</g>`;
}

/** A pattern of slanted lines. An element uses it with its id as `fill`. */
export function hatching(id: string, gap: number): string {
  const line = path('hatch', `M0 0V${gap}`);
  return `<defs><pattern id="${escapeText(id)}" width="${gap}" height="${gap}" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">${line}</pattern></defs>`;
}
interface Sheet extends Box {
  /** By default the size of the drawing. */
  readonly view?: readonly [x: number, y: number, width: number, height: number];
  /** Read aloud. Without one the drawing is hidden from screen readers. */
  readonly label?: string | undefined;
}
/** A drawing as the attributes of its root, unescaped, and the markup inside it, so that a view renders it without parsing text. */
export interface DrawingParts {
  readonly attributes: Readonly<Record<string, string>>;
  readonly content: string;
}
export function drawingParts(name: string, sheet: Sheet, content: string, data: Data = {}): DrawingParts {
  const { x, y, width, height, view = [0, 0, width, height], label } = sheet;
  const root: Record<string, string> = {};
  spell(name, data, (attribute, value) => {
    root[attribute] = value;
  });
  if (x !== undefined) root.x = f(x);
  if (y !== undefined) root.y = f(y);
  const say = label === undefined ? { 'aria-hidden': 'true' } : { role: 'img', 'aria-label': label };
  return {
    attributes: Object.assign(root, { viewBox: view.map(f).join(' '), width: f(width), height: f(height) }, say),
    content
  };
}
/** The text of a drawing from its parts. */
export function drawingText({ attributes: root, content }: DrawingParts): string {
  let out = '<svg';
  for (const [attribute, value] of Object.entries(root)) out += written(attribute, value);
  return `${out}>${content}</svg>`;
}
/** A whole drawing, also inside another one. */
export const drawing = (name: string, sheet: Sheet, content: string, data: Data = {}): string =>
  drawingText(drawingParts(name, sheet, content, data));
