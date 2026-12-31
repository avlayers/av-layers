/**
 * What a download stores, per raw chunk byte by chunk class and per frame of a point forecast: each above its
 * measured value, so no measured area is estimated below its size (docs/research/offline-pack-sizing.md).
 */
export const storedRatio = (kind: string): number =>
  kind === 'fine' ? 0.3 : kind.startsWith('lift-') ? 0.25 : kind.startsWith('field-') ? 0.2 : kind.startsWith('overview-') ? 0.5 : 0.7;

/** Stored bytes per frame of a point forecast with `levels` profile levels; without them, the measured worst case. */
export const pointFrameBytes = (levels?: number): number => levels ? 2_600 + 170 * levels : 9_200;
