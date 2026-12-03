import { LAYERS, SKY_COVER_TIERS, type LayerId } from '@av/contracts/layers';
import { layerRecord, scalarLayer } from './registry';
import type { UnitSystem } from '@av/client';
import type { ChannelView } from '../channels/channel';
import { themeOption, type MapTheme } from '../themes/registry';
import type { CloudStyleId } from '../themes/theme';
import type { GlyphId } from '../ui/glyphs';
import { WIND_STYLE_LABELS, windStopLabel, type WindHeight, type WindStyle } from '../features/wind/wind-model';

export type WeatherChannelKey = 'lift' | 'convergenceLines' | 'wind' | 'clouds' | 'rain' | 'isobars';

interface ChannelDetailContext {
  /** The selected Field, which the Field channel shows or hides. */
  readonly field?: 'lift' | LayerId;
  readonly windStyle?: WindStyle;
  readonly windHeight?: WindHeight;
  readonly units?: UnitSystem;
}

/** A dock button: copy, shortcut and row glyph. */
interface ChannelRecord<Key extends WeatherChannelKey = WeatherChannelKey> {
  readonly key: Key;
  readonly id: string;
  readonly shortLabel: string;
  readonly title: string;
  readonly hasStyles?: boolean;
  readonly shortcut?: string;
  readonly detail: (theme: MapTheme, ctx?: ChannelDetailContext) => string;
  readonly glyph: GlyphId;
  /** Glyphs that replace `glyph` for a wind style. */
  readonly styleGlyphs?: Partial<Record<WindStyle, GlyphId>>;
}

/** A weather overlay toggled by the preview intent field `visibility`. */
interface WeatherChannelRecord extends ChannelRecord<WeatherChannelKey> {
  readonly visibility: keyof Pick<ChannelView, 'liftVisible' | 'convergenceLinesVisible' | 'windVisible' | 'cloudsVisible' | 'rainVisible' | 'isobarsVisible'>;
  /** Shown only when the build publishes this data. */
  readonly needs?: 'windSupported' | 'convergenceSupported';
}

export function formatWindLevelLabel(height: WindHeight, units: UnitSystem = 'metric'): string {
  if (height === 'surface') return 'ground';
  if (height === 'lift') return 'TOL';
  return `${windStopLabel(height, units)} ${units === 'imperial' ? 'ft' : 'm'} AGL`;
}

const CLOUD_STYLE_SUMMARIES: Readonly<Record<CloudStyleId, string>> = {
  'sunlit-veil': 'Total cloud',
  nephanalysis: `Total cloud, ${SKY_COVER_TIERS.broken} / ${SKY_COVER_TIERS.overcast}% contours`,
  'satellite-ir': 'Simulated IR'
};



/** Weather overlays in dock order. */
export const WEATHER_CHANNELS: readonly WeatherChannelRecord[] = [
  {
    // Shows or hides whichever Field is selected (Lift, Climb, Convergence); the Field buttons choose which.
    key: 'lift',
    id: 'toggle-lift',
    shortLabel: 'Field',
    title: 'Forecast field',
    shortcut: 'H',
    visibility: 'liftVisible',
    detail: (theme, ctx) => {
      const field = ctx?.field ?? 'lift';
      return fieldButton(field).detail(theme);
    },
    glyph: 'field'
  },
  {
    // Lines only: the convergence fill is the Convergence Field.
    key: 'convergenceLines',
    id: 'toggle-convergence-lines',
    shortLabel: 'Convergence lines',
    title: 'Convergence lines (experimental)',
    shortcut: 'N',
    visibility: 'convergenceLinesVisible',
    needs: 'convergenceSupported',
    detail: () => 'Convergence lines, over any field',
    glyph: 'convergence-lines'
  },
  {
    key: 'wind',
    id: 'toggle-wind',
    shortLabel: 'Wind',
    title: 'Wind',
    hasStyles: true,
    shortcut: 'W',
    visibility: 'windVisible',
    needs: 'windSupported',
    detail: (_theme, ctx) => {
      const styleLabel = WIND_STYLE_LABELS[ctx?.windStyle ?? 'trails'];
      const level = formatWindLevelLabel(ctx?.windHeight ?? 'surface', ctx?.units ?? 'metric');
      return `${styleLabel} at ${level}`;
    },
    glyph: 'wind',
    styleGlyphs: { barbs: 'wind-barbs', hybrid: 'wind-hybrid' }
  },
  {
    key: 'clouds',
    id: 'toggle-clouds',
    shortLabel: 'Clouds',
    title: 'Cloud Cover',
    shortcut: 'O',
    visibility: 'cloudsVisible',
    detail: theme => CLOUD_STYLE_SUMMARIES[themeOption(theme).cloudStyle],
    glyph: 'clouds'
  },
  {
    key: 'rain',
    id: 'toggle-rain',
    shortLabel: 'Rain',
    title: 'Precipitation',
    shortcut: 'R',
    visibility: 'rainVisible',
    detail: () => 'Rain rate',
    glyph: 'rain'
  },
  {
    key: 'isobars',
    id: 'toggle-isobars',
    shortLabel: 'Isobars',
    title: 'Pressure Isobars',
    shortcut: 'I',
    visibility: 'isobarsVisible',
    detail: () => 'Sea-level pressure, 2 hPa',
    glyph: 'isobars'
  }
];


export const weatherChannel = (key: WeatherChannelKey): WeatherChannelRecord => WEATHER_CHANNELS.find(channel => channel.key === key)!;

/** A Field picker button: hover-card copy and glyph for Lift or a field layer. */
interface FieldButtonRecord {
  readonly title: string;
  readonly shortcut?: string;
  readonly detail: (theme: MapTheme) => string;
  readonly glyph?: GlyphId;
}

/** Glyphs of the field layers, keyed by layer. */
const FIELD_GLYPHS: Partial<Record<LayerId, GlyphId>> = {
  'thermal-velocity': 'climb',
  'bl-convergence': 'convergence',
  'bl-w': 'convergence',
  'star-rating': 'star-outline'
};

/** Field buttons with a key, in picker order: Lift, Climb, Convergence. */
const FIELD_KEYS: readonly { readonly field: 'lift' | LayerId; readonly key: string }[] = [
  { field: 'lift', key: 'L' }, { field: 'thermal-velocity', key: 'T' }, { field: 'bl-convergence', key: 'C' }
];

/** A Field's name as its picker button shows it. */
export const fieldName = (field: 'lift' | LayerId): string => field === 'lift' ? 'Lift' : layerRecord(field).shortName ?? LAYERS[field].label;

/** The Field button for Lift (usable thermal ceiling) or a scalar field layer (its registry name and help). */
export function fieldButton(field: 'lift' | LayerId): FieldButtonRecord {
  const shortcut = FIELD_KEYS.find(item => item.field === field)?.key;
  if (field === 'lift') return { title: 'Lift', shortcut, detail: () => 'Top of usable lift', glyph: 'lift' };
  return { title: fieldName(field), shortcut, detail: () => scalarLayer(field)?.help ?? LAYERS[field].label, glyph: FIELD_GLYPHS[field] };
}
