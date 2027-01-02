/** A glide or route profile keeps its drawing and controls while the wing moves. */
import type { Airspace } from '@av/feed';
import { format } from '@av/state';
import { asSlider, drawingParts, type DrawingParts, type Hits } from '@av/sky/svg';

export interface Scene<Along> {
  readonly hits: Hits;
  readonly svg: DrawingParts;
  wing(along: Along): DrawingParts;
}

export function profile<Paper extends { w: number; h: number }, Along>(
  paper: Paper,
  label: string,
  zones: readonly Airspace[],
  paint: (paper: Paper, zones: readonly Airspace[], hits: Hits) => string,
  wing: (paper: Paper, along: Along) => string
): Scene<Along> {
  const size = { width: paper.w, height: paper.h };
  const hits: Hits = [];
  return {
    hits,
    svg: drawingParts('', { ...size, label }, paint(paper, zones, hits)),
    wing: along => drawingParts('wing-over', size, wing(paper, along))
  };
}

/** Announce the wing position and the extra reading on that profile. */
export function wingPosition(label: string, length: number, metres: number, reading: string) {
  return asSlider({
    label,
    now: Math.round(metres),
    range: [0, Math.round(length)],
    text: `${format().distance(metres)}, ${reading}`
  });
}
