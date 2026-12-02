import type { ComponentChildren } from 'preact';

export type PointActionId = 'windgram' | 'models';

/** One button on the point card; a new action is one entry here. */
export interface PointAction {
  readonly id: PointActionId;
  readonly label: string;
  readonly hint: string;
  readonly glyph: ComponentChildren;
}

const glyph = (d: string) => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d={d} /></svg>
);

export const POINT_ACTIONS: readonly PointAction[] = [
  { id: 'windgram', label: 'Windgram', hint: 'Open the Windgram (Enter)', glyph: glyph('M4 20V4M4 20h16M8 16l3-5 3 3 5-8') },
  { id: 'models', label: 'Models', hint: 'Compare models at this point', glyph: glyph('M5 6h14M5 12h10M5 18h6') }
];
