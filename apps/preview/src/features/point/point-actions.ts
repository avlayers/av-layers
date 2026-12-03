import type { GlyphId } from '../../ui/glyphs';

export type PointActionId = 'windgram' | 'models';

/** One button on the point card; a new action is one entry here. `glyph` names its icon. */
interface PointAction {
  readonly id: PointActionId;
  readonly label: string;
  readonly hint: string;
  readonly glyph: GlyphId;
}

export const POINT_ACTIONS: readonly PointAction[] = [
  { id: 'windgram', label: 'Windgram', hint: 'Open the Windgram (Enter)', glyph: 'windgram' },
  { id: 'models', label: 'Models', hint: 'Compare models at this point', glyph: 'models' }
];
