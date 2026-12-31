import type { GlyphId } from '../../ui/glyphs';

export type PointActionId = 'windgram' | 'sounding' | 'meteogram' | 'models' | 'route';

/** One button on the point card; a new action is one entry here. `glyph` names its icon. */
interface PointAction {
  readonly id: PointActionId;
  readonly label: string;
  readonly hint: string;
  readonly glyph: GlyphId;
  /** A row in the card's ⋯ menu, beside Copy, rather than in the action column. */
  readonly inMenu?: true;
  /** An icon beside the next one, under the labelled actions; `label` is its name. */
  readonly icon?: true;
}

export const POINT_ACTIONS: readonly PointAction[] = [
  { id: 'windgram', label: 'Windgram', hint: 'Open the Windgram (Enter)', glyph: 'windgram' },
  { id: 'sounding', label: 'Sounding', hint: 'Sounding (Skew-T)', glyph: 'sounding', icon: true },
  { id: 'meteogram', label: 'Meteogram', hint: 'Meteogram', glyph: 'meteogram', icon: true },
  { id: 'models', label: 'Models', hint: 'Compare models at this point', glyph: 'models', inMenu: true },
  { id: 'route', label: 'Route', hint: 'Route from here (X)', glyph: 'route-planner' }
];

/** The Route action while a route waits behind the card. */
export const ADD_TO_ROUTE: PointAction = { id: 'route', label: 'Add', hint: 'Add to route', glyph: 'plus' };
