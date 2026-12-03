import { LAYERS, SKY_COVER_TIERS, type LayerId } from '@av/contracts/layers';
import { layerRecord, scalarLayer } from './registry';
import type { UnitSystem } from '@av/client';
import type { ChannelView } from '../channels/channel';
import { themeOption, type MapTheme } from '../themes/registry';
import type { CloudStyleId, ThemeRecord } from '../themes/theme';
import { WIND_STYLE_LABELS, windStopLabel, type WindHeight, type WindStyle } from '../features/wind/wind-model';

export type WeatherChannelKey = 'lift' | 'convergenceLines' | 'wind' | 'clouds' | 'rain' | 'isobars';
type GlyphShape = ThemeRecord['glyph'][number];

interface ChannelDetailContext {
  /** The selected Field, which the Field channel shows or hides. */
  readonly field?: 'lift' | LayerId;
  readonly windStyle?: WindStyle;
  readonly windHeight?: WindHeight;
  readonly units?: UnitSystem;
}

/** A dock button: copy, shortcut and 24×24 stroked glyph. */
interface ChannelRecord<Key extends WeatherChannelKey = WeatherChannelKey> {
  readonly key: Key;
  readonly id: string;
  readonly shortLabel: string;
  readonly title: string;
  readonly hasStyles?: boolean;
  readonly shortcut?: string;
  readonly detail: (theme: MapTheme, ctx?: ChannelDetailContext) => string;
  readonly glyph: readonly GlyphShape[];
  /** Glyphs that replace `glyph` for a wind style. */
  readonly styleGlyphs?: Partial<Record<WindStyle, readonly GlyphShape[]>>;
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

const path = (d: string, strokeWidth?: string): GlyphShape => ({ tag: 'path', attrs: strokeWidth ? { d, 'stroke-width': strokeWidth } : { d } });
const circle = (cx: string, cy: string, r: string): GlyphShape => ({ tag: 'circle', attrs: { cx, cy, r } });

// Two flows meeting from either side and rising where they meet: the Convergence Field button.
const CONVERGENCE_GLYPH = [path('M2.5 15h5.5M5.8 12.8 8 15l-2.2 2.2M21.5 15H16m2.2-2.2L16 15l2.2 2.2'), path('M12 18V4.5M8.8 7.7 12 4.5l3.2 3.2')];
// Two contour lines, one bold: the Convergence lines switch.
const CONVERGENCE_LINES_GLYPH = [path('M3 16c3-4.5 6-4.5 9-1s6 3.5 9-1', '2.4'), path('M3 9.5c3-3.5 6-3.5 9-.8s6 2.7 9-.8')];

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
    // Stacked map sheets: the forecast field drawn over the base map.
    glyph: [path('M12 4.2 3.5 8.6 12 13l8.5-4.4L12 4.2Z'), path('m3.5 12.6 8.5 4.4 8.5-4.4M3.5 16.4l8.5 4.4 8.5-4.4')]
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
    glyph: CONVERGENCE_LINES_GLYPH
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
    glyph: [path('M3 7.2h12.2a2.4 2.4 0 1 0-2.1-3.5M3 12h15.2a2.4 2.4 0 1 1-2.1 3.5M3 16.8h8.8')],
    styleGlyphs: {
      barbs: [circle('5.5', '17.5', '1.7'), path('M6.8 16.2 17.8 4.8m0 0 3.7 3m-6.8 0 3 2.5')],
      hybrid: [path('M3 7c3.2-2.4 5.8 2.4 9.2 0s4.8-1.8 7.3.4M3 13c2.8-2 5 1.8 8 0'), path('M13.5 18.2 19.5 9.5m0 0 2.5 2.2')]
    }
  },
  {
    key: 'clouds',
    id: 'toggle-clouds',
    shortLabel: 'Clouds',
    title: 'Cloud Cover',
    shortcut: 'O',
    visibility: 'cloudsVisible',
    detail: theme => CLOUD_STYLE_SUMMARIES[themeOption(theme).cloudStyle],
    glyph: [path('M6.4 17.8h11.1a3.8 3.8 0 0 0 .5-7.56A5.3 5.3 0 0 0 7.5 8.9a3.6 3.6 0 0 0-1.1 8.9Z')]
  },
  {
    key: 'rain',
    id: 'toggle-rain',
    shortLabel: 'Rain',
    title: 'Precipitation',
    shortcut: 'R',
    visibility: 'rainVisible',
    detail: () => 'Rain rate',
    glyph: [
      path('M6.4 13h10.9a3.3 3.3 0 0 0 .4-6.56A4.6 4.6 0 0 0 8.2 5.2 3.2 3.2 0 0 0 6.4 13Z'),
      path('m8.6 15.8-1.5 3.9M12.6 15.8l-1.5 3.9M16.6 15.8l-1.5 3.9')
    ]
  },
  {
    key: 'isobars',
    id: 'toggle-isobars',
    shortLabel: 'Isobars',
    title: 'Pressure Isobars',
    shortcut: 'I',
    visibility: 'isobarsVisible',
    detail: () => 'Sea-level pressure, 2 hPa',
    glyph: [
      path('M2.6 13.8C3.5 7 8.4 3.2 16 3.4c2.3.1 4.1.7 5.4 1.8'),
      path('M5.2 19C6.2 11.8 10.4 8.2 17.2 8.4c1.6.1 2.9.5 4 1.3', '1.65'),
      path('M14.2 13.5v6.4M19.2 13.5v6.4M14.2 16.7h5', '2.0')
    ]
  }
];


export const weatherChannel = (key: WeatherChannelKey): WeatherChannelRecord => WEATHER_CHANNELS.find(channel => channel.key === key)!;

/** The Stars Field's filled star, for the row and the map readouts. */
export const STAR_POINTS = '12,2.6 15.29,8.07 21.51,9.51 17.33,14.33 17.88,20.69 12,18.2 6.12,20.69 6.67,14.33 2.49,9.51 8.71,8.07';

/** A Field picker button: hover-card copy and glyph for Lift or a field layer. */
interface FieldButtonRecord {
  readonly title: string;
  readonly shortcut?: string;
  readonly detail: (theme: MapTheme) => string;
  readonly glyph: readonly GlyphShape[];
}

/** Glyphs of the field layers, keyed by layer. */
const FIELD_GLYPHS: Partial<Record<LayerId, readonly GlyphShape[]>> = {
  // A glider corkscrewing up in a thermal: how strong.
  'thermal-velocity': [
    path('M6.5 19.5c0 .9 2.5 1.5 5.5 1.5s5.5-.6 5.5-1.5-2.5-1.5-5.5-1.5-5.5-.7-5.5-1.6 2.5-1.5 5.5-1.5 5.5-.6 5.5-1.5-2.5-1.5-5.5-1.5-5.5-.7-5.5-1.6 2.5-1.5 5.5-1.5'),
    path('M12 8.8V3.5M9.2 6.3 12 3.5l2.8 2.8')
  ],
  'bl-convergence': CONVERGENCE_GLYPH,
  'bl-w': CONVERGENCE_GLYPH,
  // A five-point star.
  'star-rating': [path('M12 3.8l2.5 5.1 5.6.8-4 4 .9 5.6L12 16.6l-5 2.7.9-5.6-4-4 5.6-.8z')],
};

/** Field buttons with a key, in picker order: Lift, Climb, Convergence. */
const FIELD_KEYS: readonly { readonly field: 'lift' | LayerId; readonly key: string }[] = [
  { field: 'lift', key: 'L' }, { field: 'thermal-velocity', key: 'T' }, { field: 'bl-convergence', key: 'C' }
];

// Up from the ground to the ceiling: the Lift Field button's glyph, how high.
const LIFT_GLYPH = [path('M5 4.5h14'), path('M12 20V8.5M8 12.5l4-4 4 4'), path('M7 20h10')];

/** A Field's name as its picker button shows it. */
export const fieldName = (field: 'lift' | LayerId): string => field === 'lift' ? 'Lift' : layerRecord(field).shortName ?? LAYERS[field].label;

/** The Field button for Lift (usable thermal ceiling) or a scalar field layer (its registry name and help). */
export function fieldButton(field: 'lift' | LayerId): FieldButtonRecord {
  const shortcut = FIELD_KEYS.find(item => item.field === field)?.key;
  if (field === 'lift') return { title: 'Lift', shortcut, detail: () => 'Top of usable lift', glyph: LIFT_GLYPH };
  return { title: fieldName(field), shortcut, detail: () => scalarLayer(field)?.help ?? LAYERS[field].label, glyph: FIELD_GLYPHS[field] ?? [] };
}
