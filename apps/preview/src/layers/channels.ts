import { LAYERS, type LayerId } from '@av/contracts/layers';
import type { PinnedBuild } from '@av/client';
import { layerRecord, scalarHelp, scalarLayer } from './registry';
import type { GlyphId } from '../ui/glyphs';
import type { WindStyle } from '../features/wind/wind-model';

/** Weather overlays: the Field (`lift`) and the channels below. */
export type WeatherChannelKey = 'lift' | 'convergenceLines' | 'wind' | 'clouds' | 'rain' | 'isobars';

/** A dock button: copy, shortcut and row glyph. */
interface ChannelRecord {
  readonly id: string;
  readonly shortLabel: string;
  readonly title?: string;
  readonly shortcut: string;
  readonly glyph: GlyphId;
  /** Glyphs that replace `glyph` for a wind style. */
  readonly styleGlyphs?: Partial<Record<WindStyle, GlyphId>>;
  /** Marks an overlay channel that is still experimental (Convergence lines). */
  readonly experimental?: true;
}

/** The overlay channels the Field dock and Layers toggle. */
export const WEATHER_CHANNELS: Readonly<Record<Exclude<WeatherChannelKey, 'lift'>, ChannelRecord>> = {
  // Lines only: the convergence fill is the Convergence Field.
  convergenceLines: { id: 'toggle-convergence-lines', shortLabel: 'Convergence lines', shortcut: 'N', glyph: 'convergence-lines', experimental: true },
  wind: { id: 'toggle-wind', shortLabel: 'Wind', title: 'Wind', shortcut: 'W', glyph: 'wind', styleGlyphs: { barbs: 'wind-barbs', hybrid: 'wind-hybrid' } },
  clouds: { id: 'toggle-clouds', shortLabel: 'Clouds', shortcut: 'O', glyph: 'clouds' },
  rain: { id: 'toggle-rain', shortLabel: 'Precip', title: 'Precip and storms', shortcut: 'R', glyph: 'rain' },
  isobars: { id: 'toggle-isobars', shortLabel: 'Isobars', shortcut: 'I', glyph: 'isobars' }
};

/** A Field picker button: tooltip copy and glyph for Lift or a field layer. */
interface FieldButtonRecord {
  readonly title: string;
  readonly shortcut?: string;
  /** What the layer draws on `build`. */
  readonly detail: (build: PinnedBuild | null) => string;
  readonly glyph?: GlyphId;
  /** Marks a Field that is still experimental (Ridge, Convergence). */
  readonly experimental?: true;
}

/** Glyphs of the field layers, keyed by layer. */
const FIELD_GLYPHS: Partial<Record<LayerId, GlyphId>> = {
  'thermal-velocity': 'climb',
  'bl-convergence': 'convergence',
  'bl-w': 'convergence',
  'star-rating': 'star-outline',
  'cape-jkg': 'parcel',
  'surface-lcl-msl': 'cloud-base',
  'cloud-cover-total': 'cloud-cover',
  visibility: 'visibility'
};

/** Field shortcuts stay with their Fields across dock changes. */
const FIELD_KEYS: readonly { readonly field: 'lift' | LayerId; readonly key: string }[] = [
  { field: 'lift', key: 'L' }, { field: 'thermal-velocity', key: 'T' }, { field: 'bl-convergence', key: 'C' }, { field: 'star-rating', key: 'K' }
];

/** A Field's name as its picker button shows it. */
export const fieldName = (field: 'lift' | LayerId): string => field === 'lift' ? 'Dry top' : layerRecord(field).shortName ?? LAYERS[field].label;

/** Name, glyph and key shared by the dock, Layers and Help. */
export function fieldButton(field: 'lift' | 'ridge' | 'xc-distance' | LayerId): FieldButtonRecord {
  if (field === 'ridge') return { title: 'Ridge', detail: () => 'Ridge lift · experimental', glyph: 'terrain', experimental: true };
  if (field === 'xc-distance') return { title: 'XC', detail: () => 'Reachable XC distance · experimental', glyph: 'xc-distance', experimental: true };
  const shortcut = FIELD_KEYS.find(item => item.field === field)?.key;
  if (field === 'lift') return { title: 'Dry top', shortcut, detail: () => 'Top of usable lift', glyph: 'lift' };
  const experimental = field === 'bl-convergence' || field === 'bl-w' || field === 'visibility' ? true : undefined;
  return { title: fieldName(field), shortcut, detail: build => scalarLayer(field) ? scalarHelp(field, build) : LAYERS[field].label, glyph: FIELD_GLYPHS[field], experimental };
}
