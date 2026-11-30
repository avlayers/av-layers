import { activePalettes, type PinnedBuild, type UnitSystem } from '@av/client';
import { LIFT_RENDER_STYLE, LIFT_STEP_RENDER_STYLE, type LayerId } from '@av/contracts/layers';
import { shortLayerName } from '../forecast/forecast-model';
import { layerRecord, scalarLayer } from '../../layers/registry';
import { stopLegendColors, themeLiftLegendColors } from '../../themes/palette';
import { DEFAULT_THEME, themeOption, type MapTheme } from '../../themes/registry';

export interface LegendStop { readonly color: string; readonly label: string }
export interface LegendModel {
  readonly title: string;
  readonly unitLabel: string;
  readonly stops: readonly LegendStop[];
  readonly reference: string;
  readonly noLift: string;
  readonly cutoff: string;
}

const timeNote = (descriptor: { timeSupport: string }): string => descriptor.timeSupport.startsWith('interval')
  ? 'Aggregated over the forecast interval ending at the selected time.' : 'Instantaneous value at the selected valid time.';

/** Legend stops a scalar layer shows across its ramp range. */
const SCALAR_LEGEND_STOPS = 6;

export function legendModel(build: PinnedBuild, layer: LayerId, units: UnitSystem, theme: MapTheme = DEFAULT_THEME): LegendModel | null {
  if (scalarLayer(layer)) return scalarLegend(build, layer, theme);
  const palette = activePalettes(build.manifest.descriptors.palettes, layer, build.manifest.descriptors.layers)[0];
  if (!palette) return null;
  const descriptor = build.manifest.descriptors.layers[layer], lift = layerRecord(layer).lift;
  const altitudeUnit = units === 'imperial' ? 'ft' : 'm';
  const colors = lift ? themeLiftLegendColors(theme, palette.edges, palette.colors.length) : palette.colors;
  const colorCount = colors.length;
  const stops = colors.map((color, index) => {
    const edge = index === colorCount - 1 && palette.edges.length > colorCount ? palette.edges[colorCount] : palette.edges[index];
    const showTick = edge !== undefined && (index === 0 || index === colorCount - 1 || index === Math.floor(colorCount / 3) || index === Math.floor(colorCount * 2 / 3));
    const value = edge === undefined ? 0 : lift ? Math.round(edge * (units === 'imperial' ? 3.280839895 : 1)) : edge;
    const label = !showTick ? '' : !lift ? (value >= 100 ? String(Math.round(value)) : String(Number(value.toFixed(1)))) : value >= 1000 ? `${Number((value / 1000).toFixed(1))}k` : String(value);
    return { color, label };
  });
  const title = lift ? lift.legendTitle(altitudeUnit) : `${descriptor.label} (${palette.units})`;
  if (lift) {
    const renderStyle = build.manifest.tool.liftRenderStyle;
    const sink = build.manifest.descriptors.methods[descriptor.methodId]?.parameters.sinkRateMps;
    const opt = themeOption(theme);
    const publishedGround = !opt.remap && lift.publishedGroundColors && (renderStyle === LIFT_STEP_RENDER_STYLE || renderStyle === LIFT_RENDER_STYLE);
    return {
      title,
      unitLabel: `Lift ${altitudeUnit}`,
      stops,
      reference: `${lift.legendReference} (${opt.shortLabel}: ${opt.summary})`,
      noLift: publishedGround
        ? `No usable lift: ${opt.label} MSL colors ground elevation.`
        : 'No usable lift: clear areas over terrain relief.',
      cutoff: Number.isFinite(sink) && sink > 0 ? `Usable lift requires predicted updrafts above ${sink} m/s. Nearby terrain can cross this cutoff.` : 'Usable lift depends on the predicted updraft and terrain.'
    };
  }
  return {
    title,
    unitLabel: `${shortLayerName(layer, descriptor)} ${palette.units}`,
    stops,
    reference: `${descriptor.label} in ${palette.units}.`,
    noLift: descriptor.hideNonPositiveValues ? 'Zero or trace values are clear on the map.' : 'Shaded across all covered cells.',
    cutoff: timeNote(descriptor)
  };
}

/** A layer drawn from its scalar field: the record's ramp at even steps of its range, and its help text. */
function scalarLegend(build: PinnedBuild, layer: LayerId, theme: MapTheme): LegendModel {
  const { range: [low, high], stops, help } = scalarLayer(layer)!, descriptor = build.manifest.descriptors.layers[layer];
  const values = Array.from({ length: SCALAR_LEGEND_STOPS }, (_, index) => low + (high - low) * index / (SCALAR_LEGEND_STOPS - 1));
  const colors = stopLegendColors(stops[theme], values);
  return {
    title: `${shortLayerName(layer, descriptor)} (${descriptor.units})`,
    unitLabel: `${shortLayerName(layer, descriptor)} ${descriptor.units}`,
    stops: values.map((value, index) => ({ color: colors[index]!, label: index === values.length - 1 ? `${Number(value.toFixed(1))}+` : String(Number(value.toFixed(1))) })),
    reference: help,
    noLift: descriptor.hideNonPositiveValues ? 'Zero or trace values are clear on the map.' : `Clear at ${low} ${descriptor.units} and below.`,
    cutoff: timeNote(descriptor)
  };
}
