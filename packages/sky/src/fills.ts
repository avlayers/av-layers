/** Fills, clips and controls for the larger drawings, on their own so that an app starts without them. */
import { f } from '@av/air/math';
import { asSlider, attributes, circle, escapeText, rounded, type Data, type SliderValue } from './elements.ts';

/** A part that is dragged, or moved with the arrow keys. `slide` names its slider (apps/web/src/dom/touch.ts). */
export function control(name: string, content: string, value: SliderValue, data: Data): string {
  const slider = Object.entries(asSlider(value)).map(([key, is]) => ` ${key}="${escapeText(String(is))}"`);
  return `<g${attributes(name, data)}${slider.join('')}>${content}</g>`;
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
