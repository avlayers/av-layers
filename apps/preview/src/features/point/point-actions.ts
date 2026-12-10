import type { GlyphId } from '../../ui/glyphs';

export type PointActionId = 'windgram' | 'sounding' | 'models' | 'route';

/** One button on the point card; a new action is one entry here. `glyph` names its icon. */
interface PointAction {
  readonly id: PointActionId;
  readonly label: string;
  readonly hint: string;
  readonly glyph: GlyphId;
  /** A row in the card's ⋯ menu, beside Copy, rather than in the action column. */
  readonly inMenu?: true;
}

export const POINT_ACTIONS: readonly PointAction[] = [
  { id: 'windgram', label: 'Windgram', hint: 'Open the Windgram (Enter)', glyph: 'windgram' },
  { id: 'sounding', label: 'Sounding', hint: 'Open the Sounding (Skew-T)', glyph: 'sounding' },
  { id: 'models', label: 'Models', hint: 'Compare models at this point', glyph: 'models', inMenu: true },
  { id: 'route', label: 'Route', hint: 'Start a route here, or add this point to it', glyph: 'route', inMenu: true }
];
