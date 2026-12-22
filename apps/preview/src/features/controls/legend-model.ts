import { activePalettes, baseUnitSystem, formatClimbRate, formatNumber, resolvedClimbUnit, type DisplayUnits, type PinnedBuild } from '@av/client';
import { gridSpacingM } from '@av/contracts/geometry';
import { CONVERGENCE_LINE_MAX_SPACING_M, type LayerId } from '@av/contracts/layers';
import type { ModelId } from '@av/contracts/publication';
import { displayedGustSpeed, KPH_PER_MPS, windSpeedUnitLabel } from '@av/contracts/units';
import { STAR_GUST_ANCHORS } from '@av/soaring/parameters';
import { drawable, shortLayerName } from '../forecast/forecast-model';
import { convergenceLinesTraceable } from '../lift-map/convergence-lines-channel';
import { fieldName } from '../../layers/channels';
import type { PreviewIntent } from '../../stores/app-store';
import type { TermKey } from '../../content/term-glossary';
import { fieldOf, NO_LINES } from './field-overlays';
import { formatModelResolutionKm, modelLabel } from './topbar-model';
import { bandSwatches, rgba, swatchLand } from '../../layers/bands';
import { canHideSink, CLIMB_DRAWN_MPS, CLOUD_COVER_CLEAR_PCT, layerRecord, scalarHelp, scalarLayer, scalarScale, type ScalarLayerRecord } from '../../layers/registry';
import { CLOUD_ALPHA, CLOUD_DOT_DARK, CLOUD_HILLS_LINE } from '../lift-map/lift-colour';
import { sampleStops, stopLegendColors, themeLiftLegendColors } from '../../themes/palette';
import { DEFAULT_THEME, themeOption, type MapTheme } from '../../themes/registry';
import type { RasterSelection } from '../../channels/overlay-state';

interface LegendStop { readonly color: string; readonly label: string }
export interface LegendModel {
  readonly title: string;
  readonly stops: readonly LegendStop[];
  readonly reference: string;
  readonly noLift: string;
  readonly cutoff: string;
  /** Set on up/down layers, which can hide sink: whether they do. */
  readonly ascentOnly?: boolean;
  /** CSS background and word for cells the layer did not evaluate or hatched as a hazard, when it has them. */
  readonly veil?: { readonly color: string; readonly label: string };
  /** Each label names its swatch's band (stars), so the last one sits at its band's start, not the scale's end. */
  readonly banded?: boolean;
  /** Marks drawn over the bands (Cloud base tiers and hatch): CSS background and word. */
  readonly marks?: readonly { readonly color: string; readonly label: string; readonly term?: TermKey }[];
  /** Short note shown with the key's reference line (e.g. Ridge experimental status). */
  readonly note?: string;
  /** Glossary entry behind the title, where the layer has none of its own. */
  readonly term?: TermKey;
}

const timeNote = (descriptor: { timeSupport: string }): string =>
  descriptor.timeSupport === 'interval-maximum' ? 'Max to this time' : descriptor.timeSupport.startsWith('interval') ? 'Mean to this time' : '';

/** Legend stops a scalar layer shows across its ramp range. */
const SCALAR_LEGEND_STOPS = 6;

/** The key for `layer` on `build`, null where the build does not describe it; `linesVisible` adds convergence line levels where the layer traces them. */
export function legendModel(build: PinnedBuild, layer: LayerId, units: DisplayUnits, theme: MapTheme = DEFAULT_THEME, ascentOnly = false, linesVisible = false): LegendModel | null {
  if (!build.manifest.descriptors.layers[layer]) return null;
  if (scalarLayer(layer)) return scalarLegend(build, layer, units, theme, ascentOnly, linesVisible);
  const palette = activePalettes(build.manifest.descriptors.palettes, layer, build.manifest.descriptors.layers)[0];
  if (!palette) return null;
  const descriptor = build.manifest.descriptors.layers[layer], lift = layerRecord(layer).lift;
  const altitudeUnit = baseUnitSystem(units) === 'imperial' ? 'ft' : 'm';
  const colors = lift ? themeLiftLegendColors(theme, palette.edges, palette.colors.length) : palette.colors;
  const colorCount = colors.length;
  const stops = colors.map((color, index) => {
    const edge = index === colorCount - 1 && palette.edges.length > colorCount ? palette.edges[colorCount] : palette.edges[index];
    const showTick = edge !== undefined && (index === 0 || index === colorCount - 1 || index === Math.floor(colorCount / 3) || index === Math.floor(colorCount * 2 / 3));
    const value = edge === undefined ? 0 : lift ? Math.round(edge * (baseUnitSystem(units) === 'imperial' ? 3.280839895 : 1)) : edge;
    const label = !showTick ? '' : !lift ? (value >= 100 ? formatNumber(value) : String(Number(value.toFixed(1)))) : value >= 1000 ? `${Number((value / 1000).toFixed(1))}k` : String(value);
    return { color, label };
  });
  const title = lift ? lift.legendTitle(altitudeUnit) : `${descriptor.label} (${palette.units})`;
  if (lift) {
    const sink = build.manifest.descriptors.methods[descriptor.methodId]?.parameters.sinkRateMps;
    // The map paints MSL no-lift cells at their stored ground value unless the theme clears them (`liftPicture`), on
    // every build: the key reads the same inputs, not the build's `tool.liftRenderStyle`.
    const publishedGround = !themeOption(theme).remap && lift.publishedGroundColors;
    return {
      title,
      stops,
      reference: '',
      noLift: publishedGround ? 'No lift: ground colours' : 'No lift: clear',
      cutoff: Number.isFinite(sink) && sink > 0 ? `Lift: updraft > ${formatClimbRate(sink, units, 2)}` : ''
    };
  }
  return {
    title,
    stops,
    reference: '',
    noLift: descriptor.hideNonPositiveValues ? 'Clear: zero' : '',
    cutoff: timeNote(descriptor)
  };
}

/** A descriptor unit as the user's unit preferences show it: climb in m/s or ft/min; heights in m or ft. */
export function displayUnit(unit: string, units: DisplayUnits): { unit: string; factor: number; digits: number } {
  const imperial = baseUnitSystem(units) === 'imperial';
  if (unit === 'm/s') return resolvedClimbUnit(units) === 'ft/min' ? { unit: 'ft/min', factor: 1 / 0.00508, digits: -1 } : { unit: 'm/s', factor: 1, digits: 1 };
  if (imperial && unit === 'm') return { unit: 'ft', factor: 1 / 0.3048, digits: -1 };
  if (unit === 'm MSL') return imperial ? { unit: 'ft MSL', factor: 1 / 0.3048, digits: -1 } : { unit, factor: 1, digits: 0 };
  if (unit === '%') return { unit, factor: 1, digits: 0 };
  return { unit, factor: 1, digits: 1 };
}

/** A layer drawn from its scalar field: the record's ramp at even steps of its range, in display units, and its help text. */
function scalarLegend(build: PinnedBuild, layer: LayerId, units: DisplayUnits, theme: MapTheme, ascentOnly: boolean, linesVisible: boolean): LegendModel {
  const { range: [low, high], stops, help, bands } = scalarLayer(layer)!, descriptor = build.manifest.descriptors.layers[layer];
  if (bands && scalarLayer(layer)!.bandLabels) return labelledBandLegend(build, layer, units, theme);
  if (bands) return bandLegend(build, layer, bands, units, theme, ascentOnly, linesVisible);
  const values = Array.from({ length: SCALAR_LEGEND_STOPS }, (_, index) => low + (high - low) * index / (SCALAR_LEGEND_STOPS - 1));
  const land = swatchLand(theme), pixel = new Uint8Array(4);
  const colors = layer === 'cloud-cover-total'
    ? values.map(value => {
        sampleStops(stops[theme], value, pixel, 0);
        const a = pixel[3]!, mix = (c: number, k: number) => Math.round((c * a + land[k]! * (255 - a)) / 255);
        return rgba([mix(pixel[0]!, 0), mix(pixel[1]!, 1), mix(pixel[2]!, 2), 255]);
      })
    : stopLegendColors(stops[theme], values);
  const shown = displayUnit(descriptor.units, units);
  const grid = build.manifest.surfaces.find(surface => surface.kind === 'native')?.grid ?? null;
  const km = grid ? Math.round(gridSpacingM(grid) / 100) / 10 : null;
  // Metric keeps one decimal; converted units round to tens.
  const text = (value: number) => {
    const converted = value * shown.factor, step = 10 ** -shown.digits;
    return shown.digits > 0 ? String(Number(converted.toFixed(shown.digits))) : formatNumber(Math.round(converted / step) * step);
  };
  return {
    title: `${shortLayerName(layer, descriptor)} (${shown.unit})`,
    stops: values.map((value, index) => ({ color: colors[index]!, label: index === values.length - 1 && shown.unit !== '%' ? `${text(value)}+` : text(value) })),
    reference: help,
    ...(layer === 'cloud-cover-total' ? { note: 'High cirrus and low overcast both read high' } : {}),
    // Climb and Cloud cover stay clear up to the threshold their ramps first draw.
    noLift: descriptor.hideNonPositiveValues ? 'Clear: zero' : layer === 'thermal-velocity' ? `Clear: < ${text(CLIMB_DRAWN_MPS)} ${shown.unit}` : layer === 'cloud-cover-total' ? `Clear: < ${CLOUD_COVER_CLEAR_PCT}%` : `Clear: ≤ ${text(low)} ${shown.unit}`,
    cutoff: timeNote(descriptor) || (layer === 'cloud-cover-total' && km ? `${km} km grid` : '')
  };
}

/** The `[36, 1]` launch-gust anchor where stars cap at 1★ (`STAR_GUST_ANCHORS`). */
const [, , [STAR_GUST_LIMIT_KMH]] = STAR_GUST_ANCHORS;

/** A stepped layer with labelled bands (stars): a swatch per visible band in the theme's colour over land, then the hatch and its word. */
function labelledBandLegend(build: PinnedBuild, layer: LayerId, units: DisplayUnits, theme: MapTheme): LegendModel {
  const { bandLabels, bandUnit, veilLabel } = scalarLayer(layer)!, name = shortLayerName(layer, build.manifest.descriptors.layers[layer]);
  const { colors, hatch } = bandSwatches(theme, scalarLayer(layer)!);
  const cutoff = layer === 'star-rating'
    ? `Gust limit ${displayedGustSpeed(STAR_GUST_LIMIT_KMH / KPH_PER_MPS, units)} ${windSpeedUnitLabel(units)}`
    : '';
  return {
    title: `${name} (${bandUnit ?? build.manifest.descriptors.layers[layer]!.units})`, reference: scalarHelp(layer, build), noLift: '', cutoff, banded: true, stops: colors.map((color, i) => ({ color, label: bandLabels![i]! })),
    ...hatch ? { veil: { color: hatch, label: veilLabel ?? 'not evaluated' } } : {}
  };
}

/**
 * Convergence lines drawn over another field: the thin and bold line values at this build's grid scale. Null when `build` has no convergence lines to trace.
 */
export function convergenceLinesNote(build: PinnedBuild, units: DisplayUnits): string | null {
  const record = scalarLayer('bl-convergence');
  if (!record?.bands || !build.manifest.descriptors.layers['bl-convergence']) return null;
  return bandLegend(build, 'bl-convergence', record.bands, units, DEFAULT_THEME, false, true).noLift || null;
}

/** The three visible Visibility band swatches blended over land for `theme`. */
export function visibilitySwatches(theme: MapTheme): string[] {
  const land = swatchLand(theme), themeStops = scalarLayer('visibility')!.stops[theme];
  return [0, 1, 2].map(i => {
    const { r, g, b, a } = themeStops[2 * i]!, mix = (c: number, k: number) => Math.round((c * a + land[k]! * (255 - a)) / 255);
    return rgba([mix(r, 0), mix(g, 1), mix(b, 2), 255]);
  });
}

/**
 * A stepped layer: one swatch per band, labelled by its lower edge in the grid's scale, and the scale it was drawn at. Ascent only drops the sink bands;
 * `linesVisible` adds the traced line levels.
 */
function bandLegend(build: PinnedBuild, layer: LayerId, all: NonNullable<ScalarLayerRecord['bands']>, units: DisplayUnits, theme: MapTheme, ascentOnly: boolean, linesVisible: boolean): LegendModel {
  const record = scalarLayer(layer), veil = record?.veil?.[theme];
  const hidesSink = canHideSink(layer), bands = hidesSink && ascentOnly ? all.filter((_, i) => (all[i + 1]?.from ?? 1) > 0) : all, descriptor = build.manifest.descriptors.layers[layer], shown = displayUnit(descriptor.units, units), name = shortLayerName(layer, descriptor);
  const grid = build.manifest.surfaces.find(surface => surface.kind === 'native')?.grid ?? null, scale = scalarScale(layer, grid);
  // Whole-unit labels (ft/min) round to at most half the narrowest band, so each edge keeps its own label and stays near its value.
  const gap = Math.min(...all.slice(2).map((band, i) => band.from - all[i + 1]!.from)) * scale * shown.factor, step = gap >= 20 ? 10 : gap >= 10 ? 5 : 1;
  const text = (value: number) => {
    const converted = value * scale * shown.factor;
    if (record?.labelStep) return formatNumber(Math.round(converted / record.labelStep) * record.labelStep);
    return shown.digits > 0 ? converted.toFixed(2) : String(Math.round(converted / step) * step);
  };
  const spacingM = grid ? gridSpacingM(grid) : null, km = spacingM ? Math.round(spacingM / 100) / 10 : null;
  if (layer === 'visibility') {
    const imperial = baseUnitSystem(units) === 'imperial';
    const labels = imperial ? ['< 0.9', '0.9–3.1', '3.1–6.2'] : ['< 1.5', '1.5–5', '5–10'];
    const colors = visibilitySwatches(theme);
    return {
      title: `${name} (${imperial ? 'mi' : 'km'})`,
      stops: labels.map((label, i) => ({ color: colors[i]!, label })),
      banded: true,
      reference: scalarHelp(layer, build),
      note: 'Experimental · still calibrating from model visibility.',
      noLift: imperial ? 'Clear: ≥ 6.2 mi' : 'Clear: ≥ 10 km',
      cutoff: km ? `${km} km grid` : ''
    };
  }
  const lines = linesVisible && record?.lines && spacingM !== null && spacingM <= CONVERGENCE_LINE_MAX_SPACING_M
    ? `Lines ${text(record.lines[0]!)} / bold ${text(record.lines.at(-1)!)} ${shown.unit}` : '';
  return {
    title: `${name} (${shown.unit})`,
    stops: bands.map((band, i) => ({ color: band.color, label: i === 0 ? `< ${text(bands[1]!.from)}` : i === bands.length - 1 ? `> ${text(band.from)}` : text(band.from) })),
    // Cloud base's title already says MSL; its key carries only the marks.
    reference: layer === 'surface-lcl-msl' ? '' : scalarHelp(layer, build),
    noLift: lines,
    cutoff: km ? `${km} km grid` : '',
    ...hidesSink ? { ascentOnly } : {},
    ...layer === 'bl-convergence' || layer === 'bl-w' ? { note: 'Experimental · still calibrating from model vertical motion.' } : {},
    ...record?.cloudTiers ? { marks: CLOUD_MARKS } : {},
    ...veil ? { veil: { color: rgba(veil), label: record?.veilLabel ?? 'not evaluated' } } : {}
  };
}

/** Cloud base's marks as the map draws them (`colourCloud`), over a 1–2 km band. */
const CLOUD_MARKS = (() => {
  const { color } = scalarLayer('surface-lcl-msl')!.bands![1]!, band = (alpha: number) => rgba([parseInt(color.slice(1, 3), 16), parseInt(color.slice(3, 5), 16), parseInt(color.slice(5, 7), 16), alpha]);
  return [
    { color: band(CLOUD_ALPHA[1]), label: 'maybe' },
    { color: `radial-gradient(circle, ${rgba(CLOUD_DOT_DARK)} 0.9px, transparent 1.2px) 0 0 / 5px 5px, ${band(CLOUD_ALPHA[0])}`, label: 'spreads out' },
    { color: `repeating-linear-gradient(45deg, ${rgba(CLOUD_HILLS_LINE)} 0 1px, transparent 1px 5px)`, label: 'base near hilltops' }
  ];
})();

/** What the Field dock and the key say about the chosen Field and convergence on this build. */
interface FieldNotes {
  /** The build draws the Convergence field. */
  readonly convergence: boolean;
  /** Why convergence lines cannot draw on this build. */
  readonly linesBlocked?: string;
  /** Why the chosen Field is not drawn here ("Not in GFS; showing Lift"), or empty. */
  readonly field: string;
}

/**
 * Notes for the pinned `build`. A Field the build lacks stays chosen; lines on a grid too coarse stay on
 * and say why nothing draws. `fixture` names the offline fixture's model, or null.
 */
export function fieldNotes(intent: Pick<PreviewIntent, 'requestedLayer' | 'customLayer'> & Partial<PreviewIntent>, build: PinnedBuild | null, fixture: ModelId | null, resolving = false): FieldNotes {
  const convergence = !!build && drawable(build, 'bl-convergence');
  const label = fixture ? 'This fixture' : build ? modelLabel(build.manifest.model) : '';
  const km = build && !fixture ? formatModelResolutionKm(build.manifest.model) : null;
  const missing = !resolving && !!build && !!intent.requestedLayer && fieldOf(intent.requestedLayer) !== fieldOf(intent.customLayer);
  return {
    convergence,
    linesBlocked: convergence && !convergenceLinesTraceable(build) ? `Too coarse: ${label}${km ? ` ${km}` : ''}` : undefined,
    field: missing ? `Not in ${label}; showing ${fieldName(intent.customLayer ?? 'lift')}` : ''
  };
}

/** What convergence lines over the `displayed` Field show, or why they cannot draw; null without lines. */
export function linesNote(intent: PreviewIntent, notes: FieldNotes, displayed: RasterSelection | null): string | null {
  if (!intent.convergenceLinesVisible || intent.peeking || !displayed || displayed.layer === 'bl-convergence' || displayed.layer === 'surface-lcl-msl') return null;
  return !notes.convergence ? NO_LINES : notes.linesBlocked ?? convergenceLinesNote(displayed.build, intent.units);
}

/** A ramp's stops as one CSS gradient, left to right. */
export function spectrumGradientCss(stops: readonly LegendStop[]): string {
  if (!stops.length) return 'transparent';
  if (stops.length === 1) return stops[0]!.color;
  const parts = stops.map((stop, index) => `${stop.color} ${Math.round((index / (stops.length - 1)) * 1000) / 10}%`);
  return `linear-gradient(90deg, ${parts.join(', ')})`;
}
