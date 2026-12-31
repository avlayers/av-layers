/**
 * What a download stores per raw chunk byte, by chunk class, and per frame of a point forecast, set from the weighted
 * ratios measured on 28 and 31 December 2026 (some runs store `fine` and `lift` a few percent above them), so no
 * measured area is estimated below its size, though one model of it can be (docs/research/offline-pack-sizing.md).
 * A kind it does not name, such as `wind`, takes the highest.
 */
export const storedRatio = (kind: string): number =>
  kind === 'fine' ? 0.3 : kind.startsWith('lift-') ? 0.25 : kind.startsWith('field-') ? 0.2 : kind.startsWith('overview-') ? 0.55 : 0.75;

/** Stored bytes per frame of a point forecast with `levels` profile levels; without them, the measured worst case. */
export const pointFrameBytes = (levels?: number): number => levels ? 2_600 + 170 * levels : 9_200;
