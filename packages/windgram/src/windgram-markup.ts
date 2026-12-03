// SVG/HTML string helpers shared by the chart and its key.

import { svgNumber as fmt } from './windgram-format.ts';

export const SVG_NS = 'http://www.w3.org/2000/svg';
export const escapeMarkup = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
export const svgText = (x: number, y: number, value: string, attrs = '') =>
  `<text x="${fmt(x)}" y="${fmt(y)}" ${attrs}>${escapeMarkup(value)}</text>`;
/** The grey hatch the charts draw where the model has no data. */
export const missingDataPattern = (id: string) =>
  `<pattern id="${id}" width="8" height="8" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="#a7a4c0"/><path d="M0 0L8 8M-2 6L2 10M6-2L10 2" stroke="#77758f" stroke-width="1"/></pattern>`;
