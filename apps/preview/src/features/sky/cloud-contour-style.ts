/** The total-cover contour strokes, shared by the map's line layers and the key's line chips. Dashes in line widths. */
export const CLOUD_CONTOUR_STROKE = {
  broken: { width: 1.05, dash: [3, 2.5], halo: 2.0 },
  overcast: { width: 1.35, dash: [5, 2], halo: 2.8 }
} as const;
/** Opacity of the white halo under both contour strokes. */
export const CLOUD_CONTOUR_HALO_OPACITY = 0.65;
