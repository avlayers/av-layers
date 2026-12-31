/**
 * Builds SVG as text. An element gets its geometry, a class and data; its look is in the stylesheets of the drawings (`@layer drawing`).
 * All text and data is escaped here.
 */
import { drawnScale, type DrawnSize } from '@av/tokens';
import { f } from '@av/air/math';
import type { Command } from '@av/state';

/**
 * Data of an element. A number becomes a custom property the stylesheet calculates with, a word or `true` a data attribute it selects by:
 * `{ cover: 0.4, verdict: 'care' }` is `data-verdict="care" style="--cover:0.4"`. `fill`, `clip` and `filter` are ids of a gradient or
 * pattern, a clip path and a filter in the same drawing. `act` is the command of a tap.
 */
export type Data = Readonly<Record<string, number | string | boolean | null | undefined>> & {
  readonly act?: Command | null | undefined;
};
const REFERENCES: Readonly<Record<string, string>> = { fill: 'fill', clip: 'clip-path', filter: 'filter' };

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

const rounded = (value: number): number => Math.round(value * 1000) / 1000;
function attributes(name: string, data: Data): string {
  let out = name && ` class="${name}"`;
  let style = '';
  for (const [key, value] of Object.entries(data)) {
    const reference = REFERENCES[key];
    if (typeof value === 'number') style += `--${key}:${rounded(value)};`;
    else if (reference) out += value ? ` ${reference}="url(#${value})"` : '';
    else if (value === true) out += ` data-${key}=""`;
    else if (value) out += ` data-${key}="${escapeText(value)}"`;
  }
  return style ? `${out} style="${style}"` : out;
}

export const path = (name: string, d: string, data: Data = {}): string => `<path${attributes(name, data)} d="${d}"/>`;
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
/** Widths of characters in our typeface in its strong weight, em. Each has the first one that fits. */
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
    ...(text === undefined ? {} : { 'aria-valuetext': text })
  }) as const;
/** A part that is dragged, or moved with the arrow keys. `slide` names its slider (apps/web/src/dom/touch.ts). */
export function control(name: string, content: string, value: SliderValue, data: Data): string {
  const slider = Object.entries(asSlider(value)).map(([key, is]) => ` ${key}="${escapeText(String(is))}"`);
  return `<g${attributes(name, data)}${slider.join('')}>${content}</g>`;
}
/** Moves, turns and scales a drawing. */
export function placed({ x = 0, y = 0, turn = 0, scale = 1, side = 1 }: Shift, content: string): string {
  const parts = [
    `translate(${f(x)} ${f(y)})`,
    ...(scale === 1 && side === 1 ? [] : [`scale(${rounded(scale * side)} ${rounded(scale)})`]),
    ...(turn ? [`rotate(${Math.round(turn)})`] : [])
  ];
  return `<g transform="${parts.join(' ')}">${content}</g>`;
}

/** A colour of a gradient: its class, its place from 0 to 1, and data. */
export type Stop = readonly [name: string, share: number, data?: Data];
interface Line {
  readonly x1?: number;
  readonly x2?: number;
  readonly y1?: number;
  readonly y2?: number;
}
/**
 * A linear gradient, for `fill` in the drawing that names it. Without a line it runs from the top of the element to its bottom, else
 * between two points of the paper.
 */
export function gradient(id: string, stops: readonly Stop[], line?: Line): string {
  const { x1 = 0, x2 = 0, y1 = 0, y2 = 0 } = line ?? { y2: 1 };
  const units = line ? ' gradientUnits="userSpaceOnUse"' : '';
  const colours = stops.map(
    ([name, share, data = {}]) => `<stop${attributes(name, data)} offset="${rounded(share)}"/>`
  );
  return `<defs><linearGradient id="${id}"${units} x1="${f(x1)}" x2="${f(x2)}" y1="${f(y1)}" y2="${f(y2)}">${colours.join('')}</linearGradient></defs>`;
}

/** A pattern of slanted lines. An element uses it with its id as `fill`. */
export function hatching(id: string, gap: number): string {
  const line = path('hatch', `M0 0V${gap}`);
  return `<defs><pattern id="${id}" width="${gap}" height="${gap}" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">${line}</pattern></defs>`;
}
/** A pattern of dots in two offset rows. An element uses it with its id as `fill`. */
export function dots(id: string, gap: number): string {
  const art = circle('dot', gap / 2, gap / 2, 0.9) + circle('dot', gap * 1.5, gap * 1.5, 0.9);
  return `<defs><pattern id="${id}" width="${gap * 2}" height="${gap * 2}" patternUnits="userSpaceOnUse">${art}</pattern></defs>`;
}
/** A blur by px across and down. An element uses it with its id as `filter`. */
export const blur = (id: string, x: number, y: number): string =>
  `<defs><filter id="${id}" x="0" y="0" width="1" height="1"><feGaussianBlur stdDeviation="${f(x)} ${f(y)}"/></filter></defs>`;
/** A clip shape. An element uses it with its id as `clip`. */
export const clipShape = (id: string, shape: string): string => `<defs><clipPath id="${id}">${shape}</clipPath></defs>`;

interface Sheet extends Box {
  /** By default the size of the drawing. */
  readonly view?: readonly [x: number, y: number, width: number, height: number];
  /** Read aloud. Without one the drawing is hidden from screen readers. */
  readonly label?: string;
}
/** A whole drawing, also inside another one. */
export function drawing(name: string, sheet: Sheet, content: string, data: Data = {}): string {
  const { x, y, width, height, view = [0, 0, width, height], label } = sheet;
  const place = `${x === undefined ? '' : ` x="${f(x)}"`}${y === undefined ? '' : ` y="${f(y)}"`}`;
  const say = label === undefined ? 'aria-hidden="true"' : `role="img" aria-label="${escapeText(label)}"`;
  return `<svg${attributes(name, data)}${place} viewBox="${view.map(f).join(' ')}" width="${f(width)}" height="${f(height)}" ${say}>${content}</svg>`;
}
