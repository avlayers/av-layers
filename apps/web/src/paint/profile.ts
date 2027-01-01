/** A glide or route profile keeps its drawing and controls while the wing moves. */
import type { Airspace } from '@av/feed';
import { drawing, type Hits } from '@av/sky/svg';

export interface Scene<Along> {
  readonly hits: Hits;
  readonly svg: string;
  wing(along: Along): string;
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
    svg: drawing('', { ...size, label }, paint(paper, zones, hits)),
    wing: along => drawing('wing-over', size, wing(paper, along))
  };
}
