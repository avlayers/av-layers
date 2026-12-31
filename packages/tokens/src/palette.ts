/** Colours shared by the stylesheet and canvases. The full theme is only needed to generate CSS. */
export const NAVY = '#15304f';
export const WHITE = '#ffffff';
export const MIDNIGHT = '#0b1826';
export const paint = {
  care: '#f5b324',
  no: '#b3261e',
  plan: '#1d5bd6',
  'plan-edge': '#0f3e9e',
  convergence: '#5a0f2a',
  'under-layer': '#f6f6f3',
  lightning: '#ffd54a',
  rain: '#2f7ec0',
  'no-data': '#7d8fa3'
} as const;
export const CLIMB = ['#3b82c4', '#3ec483', '#f2c12e', '#f58220', '#e5484d', '#b91c5c'] as const;

/** Airspace boundaries on light and dark ground. */
export const lines = {
  'no-text': [paint.no, '#ff9a90'],
  'airspace-line': ['#5a3e9b', '#b9a2f2'],
  'notam-line': ['#2b7a78', '#6fc3bf']
} as const;

/** Lines on the slopes. The guide explains them in the same colours. */
export const slopeLines = { lift: '#e8591f', base: '#5c6d83', freezing: '#1f62a8' } as const;
