export type PointActionId = 'windgram' | 'models' | 'route';

/** One button on the point card; a new action is one entry here. `glyph` is a 24-unit SVG path. */
interface PointAction {
  readonly id: PointActionId;
  readonly label: string;
  readonly hint: string;
  readonly glyph: string;
  /** A round icon in the card's head, beside Copy, where the action column has no room. */
  readonly inHead?: true;
}

export const POINT_ACTIONS: readonly PointAction[] = [
  { id: 'windgram', label: 'Windgram', hint: 'Open the Windgram (Enter)', glyph: 'M4 20V4M4 20h16M8 16l3-5 3 3 5-8' },
  { id: 'models', label: 'Models', hint: 'Compare models at this point', glyph: 'M5 6h14M5 12h10M5 18h6' },
  { id: 'route', label: 'Route', hint: 'Start a route here, or add this point to it', glyph: 'M5 19l5-9 5 5 4-10M5 19h.01M19 5h.01', inHead: true }
];
