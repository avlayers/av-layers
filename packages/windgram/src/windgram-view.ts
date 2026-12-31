// Assemble time, altitude and profile geometry for a Windgram day.

import { SURFACE_WIND_AGL_M } from '@av/soaring/parameters';
import { isUtcZone, longitudeOffsetHours } from '@av/client';
import { timeZoneOffsetMinutesAt } from '@av/client/timezone';
import { windFromComponents } from '@av/soaring';
import type { HourSampling, PublishedForecastHour as ProfileHour, SiteForecast } from './internal-meteo.ts';
import type {
  WindgramCloudLayerSummary,
  WindgramLayout,
  WindgramHour as PublicHour,
  WindgramOptions,
} from './scene-types.ts';
import { buildInversionAndCloudDeckPaths, stabilityPixelNodesForHour } from './windgram-atmosphere.ts';
import { buildClimbDomeFieldPaths } from './windgram-climb.ts';
import {
  analyzeHourCloudLayers,
  buildSkyCoverSpans,
  hourPilotCeiling,
  type HourCloudAnalysis,
  type SkyCoverSpan,
} from './windgram-clouds.ts';
import {
  celsiusToFahrenheit,
  finiteScalar,
  roundedElevationLabel,
  gustNoun,
  mpsToKnots,
  type DisplayUnits,
} from './windgram-format.ts';
import { temperatureContours, type TemperatureContour } from './windgram-geometry.ts';
import {
  crossings,
  hourSampling,
  linearPath,
  sampleHeight,
  type Point,
} from './windgram-sampling.ts';
import { buildWindgramVerticalScale } from './windgram-scale.ts';
import { heightToY, type WindgramScale } from './windgram-vertical.ts';
import {
  buildWindgramTimeLayout,
  formatWindgramHourLabel,
  windgramClock,
  hourSteps,
  hourX,
  visibleWindgramHourIndices,
  selectWindgramHours,
  type WindgramTimeTick,
} from './windgram-time-axis.ts';
import { resolveWindgramPresentation, type WindgramPresentation } from './windgram-presentation.ts';

export interface WindgramBarb {
  x: number;
  y: number;
  heightM: number;
  hourIndex: number;
  speedKt: number;
  directionDeg: number;
  southernHemisphere: boolean;
  interpolated: boolean;
  surface: boolean;
}
export interface WindgramCloud {
  hourIndex: number;
  x: number;
  y: number;
  cumulus: WindgramCloudLayerSummary;
  gapBefore: boolean;
  left: number;
  right: number;
  columnWidth: number;
  panelLeft: number;
  panelRight: number;
}
interface WindgramSeries {
  key: string;
  label: string;
  color: string;
  dash: string | null;
  path: string;
}
/** An outlook day's change since the previous run: `4→2★` for the banner, `was 4 stars at 06Z` for its name. */
export interface OutlookChange { readonly figures: string; readonly was: string }
export interface WindgramDayPanel {
  readonly dateKey: string;
  readonly label: string;
  readonly isBestDay: boolean;
  /** On an outlook day, its figure for the banner's name (`about 3 stars`, `hazard` or empty); otherwise null. */
  readonly outlook: string | null;
  /** On an outlook day whose stars changed since the previous run (`OutlookChange`); otherwise null. */
  readonly change: OutlookChange | null;
  readonly isSelectedDay: boolean;
  readonly left: number;
  readonly width: number;
  readonly columnWidth: number;
  readonly startHourIndex: number;
  readonly endHourIndex: number;
  readonly visibleAxisIndices: readonly number[];
  readonly seamX: number | null;
  readonly seamWidth: number;
  readonly uncoveredSpans: readonly { readonly x: number; readonly width: number }[];
}
export interface WindgramHour extends PublicHour {
  temperatureF: number | null;
  gustKt: number | null;
}
export interface WindgramView extends WindgramLayout {
  gustLabel: string;
  capeLabel: string;
  capeFactor?: number;
  precipitationSemantics: 'instantRate' | 'windowMeanRate' | null;
  sourceHours: readonly ProfileHour[];
  offsetMinutes: number;
  presentation: WindgramPresentation;
  hours: WindgramHour[];
  dayPanels?: readonly WindgramDayPanel[];
  /** Daylight axis includes empty columns outside the selected run's coverage. */
  timeAxis: WindgramTimeTick[];
  fields: { className: string; path: string }[];
  cloudDeckFields?: { className: string; path: string }[];
  skyCoverSpans?: readonly SkyCoverSpan[];
  contours: TemperatureContour[];
  barbs: WindgramBarb[];
  clouds: WindgramCloud[];
  freezing: { x: number; y: number; hourIndex: number }[];
  series: WindgramSeries[];
  sampling: readonly HourSampling[];
  cloudAnalyses?: readonly HourCloudAnalysis[];
}

type WindgramSeriesSpec = readonly [
  key: string,
  label: string,
  color: string,
  dash: string | null,
  heightFn: (hour: ProfileHour, floorM: number) => number | null,
];

function formatAltitudeAxisLabels(hours: readonly ProfileHour[], system: DisplayUnits): string[] {
  return hours
    .flatMap(hour => [
      hour.modelTerrainM,
      hour.fineTerrainM ?? null,
      hour.mapLift.mslM,
      hour.nativeUsableLiftTopM ?? null,
      ...hour.levels.map(level => level.heightM),
    ])
    .filter((height): height is number => typeof height === 'number' && Number.isFinite(height))
    .map(height => roundedElevationLabel(height, system));
}

function resolveSceneTimeZoneMeta(
  profile: SiteForecast,
  timeZone: string,
  firstHour: ProfileHour | undefined,
): { isUtcFallback: boolean; offsetMinutes: number } {
  const isUtcFallback = Boolean(profile.site.isUtcFallback) || isUtcZone(timeZone);
  const refInstantMs = firstHour ? Date.parse(firstHour.validAt) : NaN;
  const offsetMinutes = Number.isFinite(refInstantMs)
    ? timeZoneOffsetMinutesAt(refInstantMs, timeZone)
    : isUtcFallback
      ? 0
      : Number.isFinite(profile.site.longitude)
        ? longitudeOffsetHours(profile.site.longitude) * 60
        : 0;
  return { isUtcFallback, offsetMinutes };
}

function toWindgramHour(
  hour: ProfileHour,
  x: number,
  labelTime: Intl.DateTimeFormat,
): WindgramHour {
  const temp = finiteScalar(hour.surface.temperatureC);
  const gust = finiteScalar(hour.surface.windGustMps);
  return {
    validAt: hour.validAt,
    label: formatWindgramHourLabel(hour.validAt, labelTime),
    x,
    temperatureF: temp === null ? null : celsiusToFahrenheit(temp),
    usableLiftTopM: hourPilotCeiling(hour)?.m ?? null,
    thermalVelocityMps: hour.thermalVelocityMps,
    gustKt: gust === null ? null : mpsToKnots(gust),
  };
}

function collectMissingFieldMaskPaths(args: {
  stabilityPixelNodes: readonly (readonly { distanceFromBottomPx: number; value: number }[])[];
  sampling: readonly HourSampling[];
  bounds: readonly { left: number; width: number }[];
  scale: WindgramScale;
  plotHeight: number;
}): string[] {
  const { stabilityPixelNodes, sampling, bounds, scale, plotHeight } = args;
  const { top, bottom } = scale;
  const y = (z: number) => heightToY(scale, z);
  const paths: string[] = [];

  stabilityPixelNodes.forEach((nodes, i) => {
    const rawNodes = sampling[i]!.lapseCPer1000Ft;
    const { left: bLeft, width: bWidth } = bounds[i]!;
    if (bWidth <= 0) return;
    const validNodes = nodes.filter(n => Number.isFinite(n.value));
    const highestValidPx = validNodes.at(-1)?.distanceFromBottomPx ?? 0;
    let missingSpan: { baseY: number; topY: number } | null = null;
    for (let k = 0; k + 1 < rawNodes.length; k += 2) {
      const a = rawNodes[k]!, b = rawNodes[k + 1]!;
      if (Number.isFinite(a.value) && Number.isFinite(b.value)) continue;
      const topY = y(b.altitudeM);
      if (bottom - topY > highestValidPx + 0.001) continue;
      const baseY = y(a.altitudeM);
      if (missingSpan && Math.abs(missingSpan.topY - baseY) < 0.05) missingSpan.topY = topY;
      else {
        if (missingSpan && missingSpan.baseY > missingSpan.topY) {
          paths.push(`M${bLeft},${missingSpan.topY}h${bWidth}v${missingSpan.baseY - missingSpan.topY}h-${bWidth}Z`);
        }
        missingSpan = { baseY, topY };
      }
    }
    if (missingSpan && missingSpan.baseY > missingSpan.topY) {
      paths.push(`M${bLeft},${missingSpan.topY}h${bWidth}v${missingSpan.baseY - missingSpan.topY}h-${bWidth}Z`);
    }
    const missingHeight = validNodes.length ? bottom - highestValidPx - top : plotHeight;
    if (missingHeight > 0) {
      paths.push(`M${bLeft},${top}h${bWidth}v${missingHeight}h-${bWidth}Z`);
    }
  });

  return paths;
}

function populateHourColumnMarks(args: {
  hours: readonly ProfileHour[];
  sampling: readonly HourSampling[];
  cloudAnalyses: readonly HourCloudAnalysis[];
  viewHours: readonly { x: number }[];
  bounds: readonly { left: number; width: number }[];
  scale: WindgramScale;
  southernHemisphere: boolean;
  panelLeft: number;
  panelRight: number;
  defaultColWidth: number;
  gapBefore: readonly boolean[];
  barbIndices?: ReadonlySet<number>;
  barbs: WindgramBarb[];
  freezing: { x: number; y: number; hourIndex: number }[];
  clouds: WindgramCloud[];
}): void {
  const {
    hours,
    sampling,
    cloudAnalyses,
    viewHours,
    bounds,
    scale,
    southernHemisphere,
    panelLeft,
    panelRight,
    defaultColWidth,
    barbIndices,
    barbs,
    freezing,
    clouds,
  } = args;
  const { floorM, topM, bottom } = scale;
  const y = (z: number) => heightToY(scale, z);

  hours.forEach((h, i) => {
    const sample = sampling[i]!;
    const x = viewHours[i]!.x;
    const inPanel = x >= panelLeft && x <= panelRight;
    if (inPanel && (!barbIndices || barbIndices.has(i))) {
      const addBarb = (z: number, interpolated: boolean, surface: boolean) => {
        if (z < floorM || z > topM) return;
        const u = sampleHeight(sample.windU, z), v = sampleHeight(sample.windV, z);
        if (u === null || v === null) return;
        const wind = windFromComponents(u, v);
        if (wind.speedMps === null) return;
        barbs.push({
          x,
          y: surface ? Math.min(bottom - 18, y(z)) : y(z),
          hourIndex: i,
          heightM: z,
          speedKt: mpsToKnots(wind.speedMps),
          directionDeg: wind.directionDeg ?? 0,
          southernHemisphere,
          interpolated,
          surface,
        });
      };
      for (let j = 0; j < sample.windU.length; j++) {
        const a = sample.windU[j]!, b = sample.windU[j + 1];
        const surface = h.modelTerrainM !== null && a.altitudeM === h.modelTerrainM + SURFACE_WIND_AGL_M;
        addBarb(a.altitudeM, false, surface);
        const ay = surface ? Math.min(bottom - 18, y(a.altitudeM)) : y(a.altitudeM);
        if (b && b.altitudeM - a.altitudeM <= 1000 && ay - y(b.altitudeM) >= 66) {
          addBarb((a.altitudeM + b.altitudeM) / 2, true, false);
        }
      }
    }
    const freeze = crossings(sample.temperatureC, 0)[0];
    if (inPanel && freeze !== undefined && freeze >= floorM && freeze <= topM) {
      freezing.push({ x, y: y(freeze), hourIndex: i });
    }
    const cumulus = cloudAnalyses[i]?.convectiveLayer;
    if (inPanel && cumulus && cumulus.baseM <= topM && (cumulus.baseM >= floorM || cumulus.topM > floorM)) {
      const { left, width } = bounds[i]!;
      const radius = Math.min(23, defaultColWidth * 0.44);
      // The crest is measured from the true base. Let the plot clip a base below launch.
      const baseY = bottom - (cumulus.baseM - floorM) / (topM - floorM) * (bottom - scale.top);
      clouds.push({
        hourIndex: i, x, y: baseY, cumulus, gapBefore: args.gapBefore[i]!, columnWidth: defaultColWidth, panelLeft, panelRight,
        left: Math.max(panelLeft, left, x - radius),
        right: Math.min(panelRight, left + width, x + radius),
      });
    }
  });
}

export function windgramSeriesDefinitions(): readonly WindgramSeriesSpec[] {
  const convectiveOnly = (hour: ProfileHour) => (hour.thermalVelocityMps ?? 0) > 0;
  return [
    ['thermalTopM', 'Parcel top', '#fcd34d', '6 5', (hour: ProfileHour) => (convectiveOnly(hour) ? hour.thermalTopM : null)],
    ['dryLiftTopM', 'Dry lift top', '#60a5fa', '4 3', (hour: ProfileHour) => {
      const ceiling = hourPilotCeiling(hour);
      return ceiling?.cloudBase ? ceiling.dryTopM : null;
    }],
    ['usableLiftTopM', 'Top of lift', '#134ac4', null, (hour: ProfileHour) => hourPilotCeiling(hour)?.m ?? null],
    ['nativeUsableLiftTopM', 'Model lift top', '#7dd3fc', '5 3', (hour: ProfileHour) =>
      hour.mapLift.mslM === null ? (hour.nativeUsableLiftTopM ?? null) : null],
    ['modelTerrainM', 'Model ground', '#94a3b8', '4 4', (hour: ProfileHour, floorM: number) =>
      hour.modelTerrainM !== null && hour.modelTerrainM > floorM + 5 ? hour.modelTerrainM : null],
    ['terrainM', 'Ground', '#cbd5e1', '3 4', (hour: ProfileHour, floorM: number) => {
      const fineM = hour.fineTerrainM ?? null;
      return fineM !== null && fineM > floorM + 2 ? fineM : null;
    }],
    ['surfaceLclM', 'LCL', '#f9a8d4', '3 4', (hour: ProfileHour) => (convectiveOnly(hour) ? hour.surfaceLclM : null)],
  ];
}

// Series samples are ordered in time. Keep only the stretch inside this day's seams.
function clipSeries(points: readonly (Point | null)[], left: number, right: number) {
  const clipped: (Point | null)[] = [];
  let prev: Point | null = null;
  for (const point of points) {
    if (prev && point) {
      for (const x of [left, right]) {
        if (prev.x < x && x < point.x) {
          clipped.push({ x, y: prev.y + (point.y - prev.y) * (x - prev.x) / (point.x - prev.x) });
        }
      }
    }
    if (!point || (point.x >= left && point.x <= right)) clipped.push(point);
    prev = point;
  }
  return clipped;
}

/** One day owns its samples, layer bounds and plot geometry, including in a stitched view. */
export function buildWindgramDay(
  profile: SiteForecast,
  selection: ReturnType<typeof selectWindgramHours>,
  presentation: WindgramPresentation,
  scale: WindgramScale,
  system: DisplayUnits,
  labelTime: Intl.DateTimeFormat,
  stitchedCadence?: number,
) {
  const { hours: sourceHours } = selection;
  const { floorM, topM } = scale;
  const { plotHeight } = presentation;
  const { left, columnWidth, plotWidth, xAt, emptyTimes } = buildWindgramTimeLayout(profile, selection, presentation, stitchedCadence);
  const right = left + plotWidth;
  const times = sourceHours.map(h => Date.parse(h.validAt));
  const hours = sourceHours.map((h, i) => toWindgramHour(h, xAt(times[i]!), labelTime));
  const sampling = sourceHours.map(hourSampling);
  const cloudAnalyses = sourceHours.map((h, i) => analyzeHourCloudLayers(h, sampling[i], topM));
  const emptyTick = (time: number): WindgramTimeTick => ({
    validAt: new Date(time).toISOString(),
    label: formatWindgramHourLabel(time, labelTime),
    x: xAt(time),
    hourIndex: null,
  });
  const timeAxis = [
    ...emptyTimes.map(emptyTick),
    ...hours.map(({ validAt, label, x }, hourIndex) => ({ validAt, label, x, hourIndex })),
  ].filter(tick => tick.x >= left && tick.x <= right).sort((a, b) => a.x - b.x);
  const day = {
    sourceHours, hours, timeAxis, sampling, cloudAnalyses, columnWidth,
    fields: [] as WindgramView['fields'],
    cloudDeckFields: [] as WindgramView['fields'],
    skyCoverSpans: [] as SkyCoverSpan[],
    contours: [] as TemperatureContour[],
    barbs: [] as WindgramBarb[],
    clouds: [] as WindgramCloud[],
    freezing: [] as WindgramView['freezing'],
    series: [] as WindgramSeries[],
  };
  if (!hours.length) return day;

  const bounds = hours.map((_, i) => {
    const x1 = hourX(hours, i - 0.5, columnWidth), x2 = hourX(hours, i + 0.5, columnWidth);
    const start = stitchedCadence ? Math.max(left, x1) : x1;
    return { left: start, width: Math.max(0, (stitchedCadence ? Math.min(right, x2) : x2) - start) };
  });
  const limits = { leftBound: left, rightBound: right };
  const plot = { sourceHours, viewHours: hours, scale, columnWidth, ...limits };
  const { inversionFields, waveFields, subsidenceFields, cloudDeckFields } = buildInversionAndCloudDeckPaths({ ...plot, sampling, cloudAnalyses, hours });
  day.fields = [...inversionFields, ...subsidenceFields, ...waveFields, ...buildClimbDomeFieldPaths(plot)];
  day.cloudDeckFields = cloudDeckFields;
  day.skyCoverSpans = buildSkyCoverSpans({ ...plot, highCloudOnly: cloudAnalyses.map(a => a.highCloudOnly) });

  const stabilityPixelNodes = sampling.map(s => stabilityPixelNodesForHour(s, scale));
  for (const path of collectMissingFieldMaskPaths({ stabilityPixelNodes, sampling, bounds, scale, plotHeight })) {
    day.fields.push({ className: 'windgram-missing', path });
  }
  day.contours = temperatureContours({
    ...scale, plotHeight, columnWidth, hours, sampling, ...(stitchedCadence ? limits : {}),
  }, system);

  const inset = Math.min(8, plotWidth * 0.1);
  const barbIndices = stitchedCadence ? new Set(visibleWindgramHourIndices(
    { hours, left: left + inset, plotWidth: Math.max(12, plotWidth - inset * 2) }, plotWidth < 140 ? 29 : 25,
  )) : undefined;
  populateHourColumnMarks({
    hours: sourceHours, sampling, cloudAnalyses, viewHours: hours, bounds, scale,
    southernHemisphere: profile.site.latitude < 0,
    panelLeft: left, panelRight: right, defaultColWidth: columnWidth, barbIndices, gapBefore: hourSteps(times).gapBefore,
    barbs: day.barbs, freezing: day.freezing, clouds: day.clouds,
  });

  for (const [key, label, color, dash, height] of windgramSeriesDefinitions()) {
    const points = sourceHours.map((hour, i): Point | null => {
      const z = height(hour, floorM);
      return z === null || z < floorM || z > topM ? null : { x: hours[i]!.x, y: heightToY(scale, z) };
    });
    day.series.push({ key, label, color, dash, path: linearPath(stitchedCadence ? clipSeries(points, left, right) : points) });
  }
  return day;
}

// Dimensions, clock, units and forecast labels belong to the whole chart.
export function windgramFrame(profile: SiteForecast, options: WindgramOptions, source: readonly ProfileHour[], altitudeHours = source) {
  const system = options.unitSystem;
  const altitudeLabels = formatAltitudeAxisLabels(altitudeHours, system);
  const presentation = resolveWindgramPresentation({ widthPx: options.widthPx, heightPx: options.heightPx, altitudeLabels });
  const { left, top, plotWidth, plotHeight } = presentation;
  const bottom = top + plotHeight;
  const { floorM, topM } = buildWindgramVerticalScale(altitudeHours, options.heightRange);
  const labelTime = windgramClock(options.timeZone).clock;
  const { isUtcFallback, offsetMinutes } = resolveSceneTimeZoneMeta(profile, options.timeZone, source[0]);
  const frame = {
    unitSystem: system,
    presentation,
    width: presentation.width,
    height: presentation.height,
    left,
    top,
    plotWidth,
    plotHeight,
    bottom,
    floorM,
    topM,
    launchM: options.launchM,
    ...(options.airspace?.length ? { airspace: options.airspace } : {}),
    gustLabel: gustNoun(profile.semantics.gust),
    capeLabel: profile.semantics.capeLabel ?? 'CAPE',
    capeFactor: profile.semantics.capeFactor,
    precipitationSemantics: profile.semantics.precipitation,
    offsetMinutes,
    timeZone: options.timeZone,
    ...(isUtcFallback ? { isUtcFallback: true } : {}),
  };
  return { frame, labelTime };
}

export function buildWindgramView(profile: SiteForecast, options: WindgramOptions): WindgramView {
  const selection = selectWindgramHours(profile, options);
  const { hours } = selection;
  const { frame, labelTime } = windgramFrame(profile, options, hours);
  const view: WindgramView = {
    ...frame,
    ...buildWindgramDay(profile, selection, frame.presentation, frame, frame.unitSystem, labelTime),
    selectedHourIndex: 0,
  };
  const visibleHours = visibleWindgramHourIndices(view, 0);
  view.selectedHourIndex = visibleHours.reduce((best, index) =>
    (view.hours[index].thermalVelocityMps ?? -1) > (view.hours[best].thermalVelocityMps ?? -1) ? index : best, visibleHours[0] ?? 0);
  return view;
}
