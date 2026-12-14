import type { CloudStyleId } from '../../themes/theme';

/** The total-cover contour strokes, shared by the map's line layers and the key's line chips. Dashes in line widths. */
export const CLOUD_CONTOUR_STROKE = {
  broken: { width: 1.05, dash: [3, 2.5], halo: 2.0 },
  overcast: { width: 1.35, dash: [5, 2], halo: 2.8 }
} as const;

/** Halo and overcast-line opacity by cloud style (the broken line is opaque); nephanalysis draws them firmer. */
export const cloudContourOpacity = (style: CloudStyleId): { readonly halo: number; readonly overcast: number } =>
  style === 'nephanalysis' ? { halo: 0.8, overcast: 0.94 } : { halo: 0.58, overcast: 0.66 };
