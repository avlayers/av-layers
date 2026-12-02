import { activePalettes, formatNumber, type PinnedBuild, type UnitSystem } from '@av/client';
import { gridSpacingM } from '@av/contracts/geometry';
import { CONVERGENCE_LINE_MAX_SPACING_M, LIFT_RENDER_STYLE, LIFT_STEP_RENDER_STYLE, isWholeMotionConvergence, type LayerId } from '@av/contracts/layers';
import { shortLayerName } from '../forecast/forecast-model';
import { canHideSink, layerRecord, scalarLayer, scalarScale, type ScalarLayerRecord } from '../../layers/registry';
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
  /** Set on up/down layers, which can hide sink: whether they do. */
  readonly ascentOnly?: boolean;
  /** CSS colour of the veil over cells the layer did not evaluate, when it has one. */
  readonly notEvaluated?: string;
}

const timeNote = (descriptor: { timeSupport: string }): string => descriptor.timeSupport.startsWith('interval')
  ? 'Aggregated over the forecast interval ending at the selected time.' : 'Instantaneous value at the selected valid time.';

/** Legend stops a scalar layer shows across its ramp range. */
const SCALAR_LEGEND_STOPS = 6;

export function legendModel(build: PinnedBuild, layer: LayerId, units: UnitSystem, theme: MapTheme = DEFAULT_THEME, ascentOnly = false): LegendModel | null {
  if (scalarLayer(layer)) return scalarLegend(build, layer, units, theme, ascentOnly);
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
    const label = !showTick ? '' : !lift ? (value >= 100 ? formatNumber(value) : String(Number(value.toFixed(1)))) : value >= 1000 ? `${Number((value / 1000).toFixed(1))}k` : String(value);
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

/** A descriptor unit as the user's unit system shows it: climb in ft/min and heights in ft for imperial. */
function displayUnit(unit: string, units: UnitSystem): { unit: string; factor: number; digits: number } {
  if (units === 'imperial' && unit === 'm/s') return { unit: 'ft/min', factor: 1 / 0.00508, digits: -1 };
  if (units === 'imperial' && unit === 'm') return { unit: 'ft', factor: 1 / 0.3048, digits: -1 };
  return { unit, factor: 1, digits: 1 };
}

/** A layer drawn from its scalar field: the record's ramp at even steps of its range, in display units, and its help text. */
function scalarLegend(build: PinnedBuild, layer: LayerId, units: UnitSystem, theme: MapTheme, ascentOnly: boolean): LegendModel {
  const { range: [low, high], stops, help, bands } = scalarLayer(layer)!, descriptor = build.manifest.descriptors.layers[layer];
  if (bands) return bandLegend(build, layer, bands, help, units, ascentOnly);
  const values = Array.from({ length: SCALAR_LEGEND_STOPS }, (_, index) => low + (high - low) * index / (SCALAR_LEGEND_STOPS - 1));
  const colors = stopLegendColors(stops[theme], values), shown = displayUnit(descriptor.units, units);
  // Metric keeps one decimal; converted units round to tens.
  const text = (value: number) => {
    const converted = value * shown.factor, step = 10 ** -shown.digits;
    return shown.digits > 0 ? String(Number(converted.toFixed(shown.digits))) : formatNumber(Math.round(converted / step) * step);
  };
  return {
    title: `${shortLayerName(layer, descriptor)} (${shown.unit})`,
    unitLabel: `${shortLayerName(layer, descriptor)} ${shown.unit}`,
    stops: values.map((value, index) => ({ color: colors[index]!, label: index === values.length - 1 ? `${text(value)}+` : text(value) })),
    reference: help,
    noLift: descriptor.hideNonPositiveValues ? 'Zero or trace values are clear on the map.' : `Clear at ${text(low)} ${shown.unit} and below.`,
    cutoff: timeNote(descriptor)
  };
}

/**
 * Convergence lines drawn over another field, in words: thin and bold mark moderate and strong rising
 * air at this build's grid scale. Null when `build` has no convergence lines to trace.
 */
export function convergenceLinesNote(build: PinnedBuild, units: UnitSystem): string | null {
  const record = scalarLayer('bl-convergence'), descriptor = build.manifest.descriptors.layers['bl-convergence'];
  const grid = build.manifest.surfaces.find(surface => surface.kind === 'native')?.grid ?? null;
  if (!record?.lines || !descriptor || !grid || gridSpacingM(grid) > CONVERGENCE_LINE_MAX_SPACING_M) return null;
  const shown = displayUnit(descriptor.units, units), scale = scalarScale('bl-convergence', grid);
  const text = (value: number) => shown.digits > 0 ? (value * scale * shown.factor).toFixed(2) : String(Math.round(value * scale * shown.factor));
  return `Thin lines: moderate rising air (${text(record.lines[0]!)} ${shown.unit}). Bold lines: strong (${text(record.lines.at(-1)!)} ${shown.unit}). Lines that hold for several hours are the most reliable.`;
}

const WHOLE_MOTION_CONVERGENCE_HELP = 'How fast the model\'s air rises or sinks through the upper boundary layer. Lines that hold for several hours are the most reliable.';
/** A stepped layer: one swatch per band, labelled by its lower edge in the grid's scale, and the scale it was drawn at. Ascent only drops the sink bands. */
function bandLegend(build: PinnedBuild, layer: LayerId, all: NonNullable<ScalarLayerRecord['bands']>, help: string, units: UnitSystem, ascentOnly: boolean): LegendModel {
  const record = scalarLayer(layer), veil = record?.veil;
  const hidesSink = canHideSink(layer), bands = hidesSink && ascentOnly ? all.filter((_, i) => (all[i + 1]?.from ?? 1) > 0) : all, descriptor = build.manifest.descriptors.layers[layer], shown = displayUnit(descriptor.units, units), name = shortLayerName(layer, descriptor);
  const grid = build.manifest.surfaces.find(surface => surface.kind === 'native')?.grid ?? null, scale = scalarScale(layer, grid);
  // Whole-unit labels (ft/min) round to at most half the narrowest band, so each edge keeps its own label and stays near its value.
  const gap = Math.min(...all.slice(2).map((band, i) => band.from - all[i + 1]!.from)) * scale * shown.factor, step = gap >= 20 ? 10 : gap >= 10 ? 5 : 1;
  const text = (value: number) => {
    const converted = value * scale * shown.factor;
    return shown.digits > 0 ? converted.toFixed(2) : String(Math.round(converted / step) * step);
  };
  const spacingM = grid ? gridSpacingM(grid) : null, km = spacingM ? Math.round(spacingM / 100) / 10 : null;
  const lines = record?.lines && spacingM !== null && spacingM <= CONVERGENCE_LINE_MAX_SPACING_M
    ? ` Thin lines mark ${text(record.lines[0]!)} ${shown.unit}, bold lines ${text(record.lines.at(-1)!)} ${shown.unit}.` : '';
  return {
    title: `${name} (${shown.unit})`,
    unitLabel: `${name} ${shown.unit}`,
    stops: bands.map((band, i) => ({ color: band.color, label: i === 0 ? `< ${text(bands[1]!.from)}` : i === bands.length - 1 ? `> ${text(band.from)}` : text(band.from) })),
    // Retained version 1 builds draw the whole motion. Delete with `legacyConvergence: 'v1'`.
    reference: layer === 'bl-convergence' && isWholeMotionConvergence(descriptor.methodId) ? WHOLE_MOTION_CONVERGENCE_HELP : help,
    noLift: `Grey: not evaluated where the boundary layer is shallow, stable or showery. Clear: near zero.${lines}${hidesSink ? ' Zoomed out past the model grid, sink is hidden.' : ''}`,
    cutoff: `${km ? `Scale for this model's ${km} km grid; ` : ''}colours are not comparable between models. ${timeNote(descriptor)}`,
    ...hidesSink ? { ascentOnly } : {},
    ...veil ? { notEvaluated: `rgb(${veil[0]} ${veil[1]} ${veil[2]} / ${(veil[3] / 255).toFixed(2)})` } : {}
  };
}
